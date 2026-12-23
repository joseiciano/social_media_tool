import type {
	Cred,
	PublishCtx,
	PublishInput,
	PublishResult,
} from "../../contract/types";
import { createPostStep } from "./create-post";
import type { BufferSecret } from "./secret";
import { pollUntilSent } from "./status";

/**
 * Hands the post to Buffer now (`shareNow`) and waits for Buffer to send it. Step "create" is the only create: its
 * errors are classified as a create. Steps "status <n>" are reads. The public link is released by the scheduler.
 */
export async function publishThroughBuffer(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<BufferSecret>,
): Promise<PublishResult> {
	const created = await ctx.step("create", () =>
		createPostStep(ctx, input, cred),
	);
	return pollUntilSent(
		ctx,
		cred,
		input.channel.workspaceId,
		created.bufferPostId,
	);
}
