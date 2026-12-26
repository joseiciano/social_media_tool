import { env as workerEnv } from "cloudflare:workers";
import { withStepDb } from "@app/db";
import { ZodError, z } from "zod";
import { withBufferCredential } from "../../buffer/with-buffer-credential";
import type { AdapterCtx } from "../../contract/types";
import { SecretDecryptionError } from "../../crypto/encrypt-secret";
import { createKeyRing } from "../../crypto/key-ring";
import {
	isTypedError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { logConnectEvent } from "../../oauth/log";
import { CredentialNotFoundError } from "../../stores/errors";
import { callBuffer, secretsOf, typedErrorOfMutation } from "./buffer-api";
import {
	type BufferPostRecord,
	listPendingBufferPosts,
	setBufferPostStatus,
} from "./buffer-post-store";

export const DELETE_TIMEOUT_MS = 15_000;
/** A 429 that asks for a longer wait than this ends the run for that credential: the rows stay `pending`. */
export const MAX_RATE_LIMIT_WAIT_SECONDS = 30;

export const DELETE_POST_QUERY = `mutation DeletePost($input: DeletePostInput!) {
  deletePost(input: $input) {
    __typename
    ... on MutationError { message }
  }
}`;

/** The access token is all this file reads of the secret, so a credential of either Buffer adapter works. */
const TokenOnly = z.object({ accessToken: z.string().min(1) });

const DeletePostData = z.object({
	deletePost: z.object({
		__typename: z.string(),
		message: z.string().optional(),
	}),
});

type BufferDeletionDeps = {
	/** Default: the Worker's `env`. */
	env?: Env;
	/** Vendor HTTP goes through this. Default: the global `fetch`. */
	fetch?: typeof fetch;
	/** Default 15 seconds for each `deletePost` call. */
	deleteTimeoutMs?: number;
	/** Default: `setTimeout`. Waits out a short `Retry-After`. */
	sleep?: (seconds: number) => Promise<void>;
};

export function summaryLineOfBufferPosts(count: number): string[] {
	if (count === 0) return [];
	if (count === 1) {
		return [
			"1 post we sent to Buffer that Buffer has not published yet is deleted from Buffer. If Buffer cannot delete it, delete it in Buffer yourself.",
		];
	}
	return [
		`${count} posts we sent to Buffer that Buffer has not published yet are deleted from Buffer. If Buffer cannot delete one, delete it in Buffer yourself.`,
	];
}

/** Pending posts that can be deleted: the row still names its credential. */
function deletable(rows: BufferPostRecord[]): BufferPostRecord[] {
	return rows.filter((row) => row.credentialId !== null);
}

/** The confirmation line of the `buffer-posts` entry: no line when nothing is pending. Needs a DB scope. */
export async function summarizeBufferPosts(
	workspaceId: string,
): Promise<string[]> {
	const rows = await listPendingBufferPosts(workspaceId);
	return summaryLineOfBufferPosts(deletable(rows).length);
}

function withTimeout(
	base: typeof fetch,
	timeoutMs: number,
): { fetch: typeof fetch; done: () => void; timedOut: () => boolean } {
	const controller = new AbortController();
	let expired = false;
	const timer = setTimeout(() => {
		expired = true;
		controller.abort();
	}, timeoutMs);
	return {
		fetch: ((input, init) =>
			base(input, { ...init, signal: controller.signal })) as typeof fetch,
		done: () => clearTimeout(timer),
		timedOut: () => expired,
	};
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.name : "unexpected_error";
}

type Outcome = "deleted" | "failed" | "stop";

const defaultSleep = (seconds: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

/**
 * Deletes unsent Buffer posts of the workspace at Buffer and marks each row `deleted`, in the vendor phase, so the token
 * still works. A Buffer error or timeout is logged and the row stays `pending`; rows with no credential are logged and
 * skipped. A 429 with a short `Retry-After` is waited out once; a longer one ends the run for that credential. Only a
 * database error throws. Safe to run again. Opens its own DB scope.
 */
export async function cleanupBufferPosts(
	workspaceId: string,
	deps: BufferDeletionDeps = {},
): Promise<void> {
	const env = deps.env ?? workerEnv;
	const timeoutMs = deps.deleteTimeoutMs ?? DELETE_TIMEOUT_MS;
	const sleep = deps.sleep ?? defaultSleep;
	const previousKey = (env as Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string })
		.TOKEN_ENCRYPTION_KEY_PREVIOUS;
	await withStepDb(
		{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
		async () => {
			const rows = await listPendingBufferPosts(workspaceId);
			const byCredential = new Map<string, BufferPostRecord[]>();
			for (const row of rows) {
				if (row.credentialId === null) {
					logConnectEvent("buffer_post_delete_skipped", {
						provider: "buffer",
						workspaceId,
						reason: "no_credential",
					});
					continue;
				}
				const group = byCredential.get(row.credentialId) ?? [];
				group.push(row);
				byCredential.set(row.credentialId, group);
			}
			if (byCredential.size === 0) return;
			const keyRing = await createKeyRing({
				current: env.TOKEN_ENCRYPTION_KEY,
				...(previousKey ? { previous: previousKey } : {}),
			});
			const baseFetch = deps.fetch ?? globalThis.fetch.bind(globalThis);
			for (const [credentialId, group] of byCredential) {
				const fields = { provider: "buffer", workspaceId, credentialId };
				try {
					await withBufferCredential(
						{ env, keyRing, fetch: baseFetch },
						workspaceId,
						credentialId,
						async (_adapter, cred, ctx) => {
							const secret = TokenOnly.parse(cred.secret);
							for (const row of group) {
								const outcome = await deleteOne({
									row,
									accessToken: secret.accessToken,
									ctx,
									baseFetch,
									timeoutMs,
									sleep,
									fields,
								});
								if (outcome === "stop") break;
							}
						},
					);
				} catch (error) {
					if (
						error instanceof CredentialNotFoundError ||
						error instanceof SecretDecryptionError ||
						error instanceof SyntaxError ||
						error instanceof ZodError ||
						isTypedError(error)
					) {
						logConnectEvent("buffer_post_delete_failed", {
							...fields,
							reason: reasonOf(error),
						});
						continue;
					}
					throw error;
				}
			}
		},
	);
}

type DeleteResult = "gone" | "deleted";

/** One `deletePost` call. Throws a typed error on any Buffer failure. */
async function callDeletePost(input: {
	ctx: AdapterCtx;
	accessToken: string;
	bufferPostId: string;
}): Promise<DeleteResult> {
	const data = await callBuffer(
		input.ctx,
		{
			accessToken: input.accessToken,
			query: DELETE_POST_QUERY,
			variables: { input: { id: input.bufferPostId } },
			operation: "DeletePost",
		},
		DeletePostData,
	);
	const answer = data.deletePost;
	if (answer.__typename.includes("NotFound")) return "gone";
	if (answer.message !== undefined) {
		throw typedErrorOfMutation(
			{ typename: answer.__typename, message: answer.message },
			secretsOf(input.ctx, input.accessToken),
		);
	}
	return "deleted";
}

async function deleteOne(input: {
	row: BufferPostRecord;
	accessToken: string;
	ctx: AdapterCtx;
	baseFetch: typeof fetch;
	timeoutMs: number;
	sleep: (seconds: number) => Promise<void>;
	fields: { provider: string; workspaceId: string; credentialId: string };
}): Promise<Outcome> {
	const { row, fields } = input;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const timed = withTimeout(input.baseFetch, input.timeoutMs);
		let result: DeleteResult;
		try {
			result = await callDeletePost({
				ctx: { ...input.ctx, fetch: timed.fetch },
				accessToken: input.accessToken,
				bufferPostId: row.bufferPostId,
			});
		} catch (error) {
			if (!isTypedError(error)) throw error;
			const wait =
				error instanceof RetryableError ? error.retryAfterSeconds : undefined;
			if (wait !== undefined) {
				if (attempt === 0 && wait <= MAX_RATE_LIMIT_WAIT_SECONDS) {
					logConnectEvent("buffer_post_delete_waiting", {
						...fields,
						reason: `retry_after_${wait}`,
					});
					await input.sleep(wait);
					continue;
				}
				logConnectEvent("buffer_post_delete_failed", {
					...fields,
					reason: `rate_limited_retry_after_${wait}`,
				});
				return "stop";
			}
			logConnectEvent("buffer_post_delete_failed", {
				...fields,
				reason: timed.timedOut() ? "timeout" : reasonOf(error),
			});
			return error instanceof ReconnectNeededError ? "stop" : "failed";
		} finally {
			timed.done();
		}
		await setBufferPostStatus({
			workspaceId: fields.workspaceId,
			bufferPostId: row.bufferPostId,
			status: "deleted",
		});
		logConnectEvent("buffer_post_deleted", {
			...fields,
			reason: result === "gone" ? "already_gone" : "deleted",
		});
		return "deleted";
	}
	return "failed";
}
