import { type AppSession, type Auth, MAX_PASSWORD_LENGTH } from "@app/auth";
import { getDb } from "@app/db";
import { JobAlreadyExistsError, logJob, startJob } from "@app/jobs";
import { z } from "zod";
import {
	DeletionStartFailedError,
	EmailMismatchError,
	InvalidDeletionRequestError,
	PasswordIncorrectError,
} from "./account-deletion-errors";
import {
	ACCOUNT_DELETION_JOB_TYPE,
	accountDeletionJobId,
} from "./account-deletion-workflow";

export const RequestAccountDeletionInput = z.object({
	email: z.string().min(1).max(320),
	password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export type RequestAccountDeletionInput = z.infer<
	typeof RequestAccountDeletionInput
>;

export type RequestAccountDeletionDeps = {
	auth: { api: Pick<Auth["api"], "verifyPassword" | "revokeSessions"> };
	/** The session from requireSession: the workspace id and email come only from here. */
	session: AppSession;
	headers: Headers;
	input: unknown;
	/** Test seam for the Workflow binding. Production uses `startJob`. */
	start?: typeof startJob;
};

function isWrongPassword(error: unknown): boolean {
	if (typeof error !== "object" || error === null) return false;
	const body = (error as { body?: { code?: unknown } }).body;
	return body?.code === "INVALID_PASSWORD";
}

async function markRequested(workspaceId: string): Promise<number> {
	const result = await getDb().query(
		"UPDATE workspace SET deletion_requested_at = COALESCE(deletion_requested_at, date_trunc('milliseconds', now())) WHERE id = $1 RETURNING deletion_requested_at",
		[workspaceId],
	);
	const value: unknown = result.rows[0]?.deletion_requested_at;
	if (!(value instanceof Date) && typeof value !== "string") {
		throw new Error("Workspace row not found");
	}
	return new Date(value).getTime();
}

async function readRequested(workspaceId: string): Promise<number | null> {
	const result = await getDb().query(
		"SELECT floor(extract(epoch FROM deletion_requested_at) * 1000)::bigint AS ms FROM workspace WHERE id = $1",
		[workspaceId],
	);
	const ms: unknown = result.rows[0]?.ms;
	return ms === null || ms === undefined ? null : Number(ms);
}

async function clearRequested(
	workspaceId: string,
	requestedAt: number,
): Promise<void> {
	await getDb().query(
		"UPDATE workspace SET deletion_requested_at = NULL WHERE id = $1 AND floor(extract(epoch FROM deletion_requested_at) * 1000)::bigint = $2::bigint",
		[workspaceId, String(requestedAt)],
	);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Account deletion request. Order: password, typed email, mark the workspace, start the Workflow, revoke sessions.
 * A wrong password or email deletes nothing. A failed start clears the mark and keeps the sessions.
 */
export async function requestAccountDeletion(
	deps: RequestAccountDeletionDeps,
): Promise<{ requestedAt: number }> {
	const parsed = RequestAccountDeletionInput.safeParse(deps.input);
	if (!parsed.success) throw new InvalidDeletionRequestError();
	const { email, password } = parsed.data;
	const { workspaceId, userId } = deps.session;
	const start = deps.start ?? startJob;

	try {
		await deps.auth.api.verifyPassword({
			body: { password },
			headers: deps.headers,
		});
	} catch (error) {
		if (isWrongPassword(error)) throw new PasswordIncorrectError();
		throw error;
	}
	if (email !== deps.session.email) throw new EmailMismatchError();

	const requestedAt = await markRequested(workspaceId);
	const jobId = accountDeletionJobId(workspaceId, requestedAt);
	try {
		await start(
			ACCOUNT_DELETION_JOB_TYPE,
			{ userId, workspaceId, requestedAt },
			{ id: jobId },
		);
	} catch (error) {
		if (!(error instanceof JobAlreadyExistsError)) {
			logJob("error", "account_deletion_start_failed", jobId, {
				workspaceId,
				error: errorText(error),
			});
			try {
				await clearRequested(workspaceId, requestedAt);
			} catch (clearError) {
				logJob("error", "account_deletion_clear_failed", jobId, {
					workspaceId,
					error: errorText(clearError),
				});
			}
			throw new DeletionStartFailedError({ cause: error });
		}
	}

	// A concurrent request whose start failed may have cleared the mark; then no instance will run.
	const current = await readRequested(workspaceId);
	if (current !== requestedAt) {
		logJob("error", "account_deletion_mark_lost", jobId, { workspaceId });
		throw new DeletionStartFailedError();
	}

	try {
		await deps.auth.api.revokeSessions({ headers: deps.headers });
	} catch (error) {
		// The Workflow deletes every session at the end.
		logJob("error", "account_deletion_revoke_failed", jobId, {
			workspaceId,
			error: errorText(error),
		});
	}
	logJob("info", "account_deletion_requested", jobId, {
		workspaceId,
		requestedAt,
	});
	return { requestedAt };
}
