import type {
	Cred,
	PublishCtx,
	PublishInput,
	PublishResult,
} from "../../contract/types";
import { classifyError, PermanentError, RetryableError } from "../../errors";
import { freshCredentialOf } from "../../publish-ctx";
import { LinkedinPostOptions } from "./options";
import { createPost } from "./post";
import type { LinkedinSecret } from "./secret";
import {
	finalizeUpload,
	initializeUpload,
	partsOfStep,
	stepCount,
	uploadParts,
} from "./upload";
import { fetchVideoProgress } from "./video-status";

/**
 * Runs one vendor step: a typed error leaves as it is, anything else is a read failure. Every step is
 * safe to run again (an initialize creates no post; a part is a plain write of the same bytes), so no
 * failure is `UnknownOutcome`.
 */
async function vendorCall<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		throw classifyError(error, { creates: false });
	}
}

/** Seconds to wait before status check `n + 1`: 15, 30, 60, then 120. */
export function statusWaitSeconds(n: number): number {
	return [15, 30, 60][n - 1] ?? 120;
}

/** The longest the job waits for `AVAILABLE`. */
export const MAX_PROCESSING_SECONDS = 30 * 60;

/**
 * Uploads the video in steps: `init`, `upload parts <n>`, `finalize`, then `status <n>` with sleeps until LinkedIn
 * says `AVAILABLE`. Every step that sends the token reads the credential again inside the step.
 * Step results are plain data. Upload URLs and the upload token are never logged.
 * The `post` step then creates the post once; its unknown outcomes are never run again.
 */
export async function publish(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<LinkedinSecret>,
): Promise<PublishResult> {
	const options = LinkedinPostOptions.safeParse(input.options ?? {});
	if (!options.success) {
		throw new PermanentError({
			message: "The LinkedIn post options are not valid.",
			userMessage: "The LinkedIn post options are not valid.",
		});
	}
	const { video } = input;
	if (!Number.isSafeInteger(video.sizeBytes) || video.sizeBytes < 1) {
		throw new PermanentError({
			message: "The video has no bytes to upload.",
			userMessage: "The video is empty.",
		});
	}

	const plan = await ctx.step("init", () =>
		vendorCall(async () =>
			initializeUpload(
				ctx,
				(await freshCredentialOf(ctx, cred)).secret.accessToken,
				{ memberId: cred.externalAccountId, video },
			),
		),
	);

	const etags: string[] = [];
	for (let step = 1; step <= stepCount(plan.parts); step++) {
		const sent = await ctx.step(`upload parts ${step}`, () =>
			vendorCall(() => uploadParts(ctx, video, partsOfStep(plan.parts, step))),
		);
		etags.push(...sent);
	}

	await ctx.step("finalize", () =>
		vendorCall(async () => {
			await finalizeUpload(
				ctx,
				(await freshCredentialOf(ctx, cred)).secret.accessToken,
				{ video: plan.video, uploadToken: plan.uploadToken, etags },
			);
			return { ok: true as const };
		}),
	);

	let waited = 0;
	for (let n = 1; ; n++) {
		const available = await ctx.step(`status ${n}`, () =>
			vendorCall(async () => {
				const progress = await fetchVideoProgress(
					ctx,
					(await freshCredentialOf(ctx, cred)).secret.accessToken,
					plan.video,
				);
				if (progress.state === "failed") {
					throw new PermanentError({
						message: "LinkedIn could not process the video.",
						userMessage: progress.sentence,
					});
				}
				return { available: progress.state === "available" };
			}),
		);
		if (available.available) break;
		const wait = statusWaitSeconds(n);
		if (waited + wait > MAX_PROCESSING_SECONDS) {
			throw new RetryableError({
				message: "LinkedIn is still processing the video.",
			});
		}
		await ctx.sleep(`status wait ${n}`, wait);
		waited += wait;
	}

	return ctx.step("post", async () => {
		const accessToken = await vendorCall(async () => {
			return (await freshCredentialOf(ctx, cred)).secret.accessToken;
		});
		try {
			return await createPost(ctx, accessToken, {
				memberId: cred.externalAccountId,
				video: plan.video,
				caption: input.caption,
				title: options.data.title,
			});
		} catch (error) {
			throw classifyError(error, { creates: true });
		}
	});
}
