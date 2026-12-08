import { createAuth } from "@app/auth";
import { getDb, withStepDb } from "@app/db";
import {
	defineJob,
	EXEMPT_FROM_DELETION_RULE,
	type JobContext,
	logJob,
} from "@app/jobs";
import { z } from "zod";
import { listAccountCleanups } from "./account-cleanup-registry";

export const ACCOUNT_DELETION_JOB_TYPE = "account-deletion";

/** `requestedAt` is `workspace.deletion_requested_at` in Unix milliseconds. */
export const AccountDeletionPayload = z.object({
	userId: z.string().min(1),
	workspaceId: z.uuid(),
	requestedAt: z.number().int().nonnegative(),
});

export type AccountDeletionPayload = z.infer<typeof AccountDeletionPayload>;

/** Instance id for one deletion request: `account-deletion-<workspaceId>-<requestedAt in Unix milliseconds>`. */
export function accountDeletionJobId(
	workspaceId: string,
	requestedAt: number,
): string {
	return `${ACCOUNT_DELETION_JOB_TYPE}-${workspaceId}-${requestedAt}`;
}

function dbConfig(env: Env) {
	return { connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY };
}

/**
 * Deletes the account in the background: every registered cleanup in phase order, the user's reset rows,
 * then the user, which cascades to the workspace and all its data.
 * It is exempt from the deletion rule: its own `isCurrent` is true while the request it carries is still the one on the workspace row.
 */
export const accountDeletionJob = defineJob({
	type: ACCOUNT_DELETION_JOB_TYPE,
	schema: AccountDeletionPayload,
	workspaceIdOf: EXEMPT_FROM_DELETION_RULE,
	isCurrent: (payload, ctx) =>
		withStepDb(dbConfig(ctx.env), async () => {
			const result = await getDb().query(
				"SELECT 1 FROM workspace WHERE id = $1 AND floor(extract(epoch FROM deletion_requested_at) * 1000)::bigint = $2::bigint",
				[payload.workspaceId, String(payload.requestedAt)],
			);
			return result.rows.length === 1;
		}),
	run: async (payload, ctx) => {
		try {
			await deleteAccount(payload, ctx);
		} catch (error) {
			// The Workflow ends errored: the user stays signed out and blocked, and the data stays.
			logJob("error", "account_deletion_failed", ctx.jobId, {
				workspaceId: payload.workspaceId,
				error: error instanceof Error ? error.message : String(error),
			});
			throw error;
		}
	},
});

async function deleteAccount(
	payload: AccountDeletionPayload,
	ctx: JobContext,
): Promise<void> {
	const { workspaceId, userId } = payload;
	for (const entry of listAccountCleanups()) {
		try {
			await ctx.step(`cleanup-${entry.phase}-${entry.name}`, async () => {
				await entry.cleanup(workspaceId);
				return { done: true };
			});
		} catch (error) {
			if (entry.phase !== "vendor") throw error;
			// One vendor must not block the deletion.
			logJob("error", "account_cleanup_vendor_failed", ctx.jobId, {
				workspaceId,
				cleanup: entry.name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	await ctx.step("delete-reset-password-rows", () =>
		withStepDb(dbConfig(ctx.env), async () => {
			// Better Auth does not delete these rows with the user.
			await getDb().query(
				"DELETE FROM verification WHERE identifier LIKE 'reset-password:%' AND value = $1",
				[userId],
			);
			return { done: true };
		}),
	);

	await ctx.step("delete-user", () =>
		withStepDb(dbConfig(ctx.env), async () => {
			const auth = createAuth({
				pool: getDb(),
				secret: ctx.env.BETTER_AUTH_SECRET,
				baseURL: ctx.env.BETTER_AUTH_URL,
			});
			// Deletes sessions, account rows and the user in one transaction; workspace.owner_user_id cascades.
			await (await auth.$context).internalAdapter.deleteUser(userId);
			return { done: true };
		}),
	);
}
