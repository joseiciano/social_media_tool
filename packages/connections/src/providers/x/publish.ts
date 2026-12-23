import { z } from "zod";
import type {
	Cred,
	PublishCtx,
	PublishInput,
	PublishResult,
} from "../../contract/types";
import {
	classifyError,
	PermanentError,
	UnknownOutcomeError,
} from "../../errors";
import { freshCredentialOf } from "../../publish-ctx";
import {
	appendSegments,
	appendStepCount,
	finalizeUpload,
	initializeUpload,
	segmentsOfStep,
} from "./media-upload";
import {
	fetchProcessing,
	MAX_PROCESSING_SECONDS,
	PROCESSING_TIMEOUT_MESSAGE,
	type ProcessingState,
	processingWaitSeconds,
	stateOf,
} from "./processing";
import type { XSecret } from "./secret";
import { checkSpend } from "./spend";
import { bearerAuthorization, callX } from "./x-api";

export const TWEETS_URL = "https://api.x.com/2/tweets";

const PostAnswer = z.object({
	data: z.object({ id: z.string().regex(/^[0-9]{1,30}$/) }),
});

/** A read step: a typed error leaves as it is, anything else is a `RetryableError`. */
async function vendorCall<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		throw classifyError(error, { creates: false });
	}
}

/**
 * Uploads the video and posts it. Steps: `initialize`, `append <n>` (4 segments of 4 MiB each), `finalize`,
 * `processing <n>` after each sleep, then `post`. Every step that sends the token reads the credential again
 * inside the step. Step results are plain data. `post` is sent once: a lost answer is `UnknownOutcomeError`.
 */
export async function publish(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<XSecret>,
): Promise<PublishResult> {
	const { video } = input;
	if (!Number.isSafeInteger(video.sizeBytes) || video.sizeBytes < 1) {
		throw new PermanentError({
			message: "The video has no bytes to upload.",
			userMessage: "The video is empty.",
		});
	}

	const { mediaId } = await ctx.step("initialize", () =>
		vendorCall(async () => {
			await checkSpend(ctx, { item: "post_create" }, { connecting: false });
			const fresh = await freshCredentialOf(ctx, cred);
			return {
				mediaId: await initializeUpload(ctx, fresh.secret.accessToken, video),
			};
		}),
	);

	for (let step = 1; step <= appendStepCount(video.sizeBytes); step++) {
		await ctx.step(`append ${step}`, () =>
			vendorCall(async () => {
				const fresh = await freshCredentialOf(ctx, cred);
				await appendSegments(ctx, fresh.secret.accessToken, {
					mediaId,
					video,
					indexes: segmentsOfStep(video.sizeBytes, step),
				});
				return { ok: true as const };
			}),
		);
	}

	let state: ProcessingState = await ctx.step("finalize", () =>
		vendorCall(async () => {
			const fresh = await freshCredentialOf(ctx, cred);
			const info = await finalizeUpload(ctx, fresh.secret.accessToken, mediaId);
			return stateOf(ctx, info);
		}),
	);

	let waited = 0;
	for (let n = 1; state.state !== "succeeded"; n++) {
		const wait = processingWaitSeconds(n, state.checkAfterSecs);
		if (waited + wait > MAX_PROCESSING_SECONDS) {
			throw new PermanentError({
				message: "X did not finish processing the video in time.",
				userMessage: PROCESSING_TIMEOUT_MESSAGE,
			});
		}
		await ctx.sleep(`processing wait ${n}`, wait);
		waited += wait;
		state = await ctx.step(`processing ${n}`, () =>
			vendorCall(async () => {
				const fresh = await freshCredentialOf(ctx, cred);
				return fetchProcessing(ctx, fresh.secret.accessToken, mediaId);
			}),
		);
	}

	return ctx.step("post", async () => {
		const fresh = await vendorCall(() => freshCredentialOf(ctx, cred));
		try {
			const created = await callX(
				ctx,
				{
					url: TWEETS_URL,
					method: "POST",
					headers: {
						authorization: bearerAuthorization(fresh.secret.accessToken),
						"content-type": "application/json",
					},
					body: JSON.stringify({
						...(input.caption ? { text: input.caption } : {}),
						media: { media_ids: [mediaId] },
					}),
					creates: true,
					cost: { item: "post_create" },
				},
				PostAnswer,
				(response) =>
					response.status >= 500
						? new UnknownOutcomeError({
								message: "X had a server error while creating the post.",
							})
						: undefined,
			);
			return {
				externalPostId: created.data.id,
				url: `https://x.com/${fresh.secret.username}/status/${created.data.id}`,
			};
		} catch (error) {
			throw classifyError(error, { creates: true });
		}
	});
}
