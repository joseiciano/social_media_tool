import { z } from "zod";
import type { Cred, PublishCtx, PublishResult } from "../../contract/types";
import { classifyError, PermanentError } from "../../errors";
import { freshCredentialOf } from "../../publish-ctx";
import { callBuffer, hideSecrets, secretsOf } from "./buffer-api";
import { setBufferPostStatus } from "./buffer-post-store";
import { TOKEN_VALID_FOR_MS } from "./create-post";
import type { BufferSecret } from "./secret";

/** Minutes to wait before each status call: 1, 2, 5, 10, 20, then every 30 minutes. 15 calls end 338 minutes after the create. */
export const STATUS_WAIT_MINUTES: readonly number[] = [
	1, 2, 5, 10, 20, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
];
export const MAX_STATUS_CALLS = STATUS_WAIT_MINUTES.length;

export const NOT_PUBLISHED_AFTER_6_HOURS =
	"Buffer has not published this post after 6 hours. Check Buffer.";

export const POST_QUERY = `query Post($input: PostInput!) {
  post(input: $input) {
    id
    status
    sentAt
    externalLink
    error { message }
  }
}`;

const PostData = z.object({
	post: z
		.object({
			status: z.string(),
			externalLink: z.string().nullish(),
			error: z.object({ message: z.string().nullish() }).nullish(),
		})
		.nullable(),
});

export type StatusPoll =
	| { state: "waiting" }
	| { state: "sent"; url: string | null };

/** Step "status <n>": one read of the post. Writes the row `sent` or `error`; an error status is a `PermanentError`. */
export async function statusStep(
	ctx: PublishCtx,
	cred: Cred<BufferSecret>,
	workspaceId: string,
	bufferPostId: string,
): Promise<StatusPoll> {
	const fresh = await freshCredentialOf(ctx, cred, {
		minValidityMs: TOKEN_VALID_FOR_MS,
	});
	const data = await callBuffer(
		ctx,
		{
			accessToken: fresh.secret.accessToken,
			query: POST_QUERY,
			variables: { input: { id: bufferPostId } },
			operation: "Post",
		},
		PostData,
	);
	const post = data.post;
	if (!post) {
		await markRow(workspaceId, bufferPostId, "error");
		throw new PermanentError({
			message: "Buffer has no record of the post.",
			userMessage: "Buffer no longer has this post. Check Buffer.",
		});
	}
	if (post.status === "sent") {
		await markRow(workspaceId, bufferPostId, "sent");
		return { state: "sent", url: post.externalLink ?? null };
	}
	if (post.status === "error") {
		await markRow(workspaceId, bufferPostId, "error");
		const reason = hideSecrets(
			post.error?.message ?? "",
			secretsOf(ctx, fresh.secret.accessToken),
		)
			.trim()
			.slice(0, 300);
		throw new PermanentError({
			message: "Buffer could not publish the post.",
			userMessage: reason || "Buffer could not publish this post.",
		});
	}
	return { state: "waiting" };
}

async function markRow(
	workspaceId: string,
	bufferPostId: string,
	status: "sent" | "error",
): Promise<void> {
	try {
		await setBufferPostStatus({ workspaceId, bufferPostId, status });
	} catch (error) {
		throw classifyError(error, { creates: false });
	}
}

/** Waits and polls until Buffer reports the post sent, failed, or the calls run out. */
export async function pollUntilSent(
	ctx: PublishCtx,
	cred: Cred<BufferSecret>,
	workspaceId: string,
	bufferPostId: string,
): Promise<PublishResult> {
	for (let n = 1; n <= MAX_STATUS_CALLS; n++) {
		const minutes = STATUS_WAIT_MINUTES[n - 1] ?? 30;
		await ctx.sleep(`status wait ${n}`, minutes * 60);
		const poll = await ctx.step(`status ${n}`, () =>
			statusStep(ctx, cred, workspaceId, bufferPostId),
		);
		if (poll.state === "sent") {
			return { externalPostId: bufferPostId, url: poll.url };
		}
	}
	await ctx.step("status end", async () => {
		await markRow(workspaceId, bufferPostId, "error");
		return { marked: true };
	});
	throw new PermanentError({
		message: "Buffer did not report the post as sent in time.",
		userMessage: NOT_PUBLISHED_AFTER_6_HOURS,
	});
}
