import type {
	Cred,
	PublishCtx,
	PublishInput,
	PublishResult,
} from "../../contract/types";
import { classifyError, PermanentError } from "../../errors";
import { freshCredentialOf } from "../../publish-ctx";
import {
	fetchIsLimitedChannel,
	LONG_UPLOAD_LIMIT_TEXT,
	UNVERIFIED_MAX_SECONDS,
} from "./channel-status";
import { YoutubePostOptions } from "./options";
import { PART_BYTES, startSession, uploadPart } from "./resumable";
import type { YoutubeSecret } from "./secret";
import { insertBodyOf, videoUrlOf } from "./video-resource";

/**
 * Runs one vendor step: a typed error leaves as it is, anything else is a read failure. Every step is
 * safe to run again (a session creates no video; a part first asks YouTube where to continue), so no
 * failure is `UnknownOutcome`.
 */
async function vendorCall<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		throw classifyError(error, { creates: false });
	}
}

/** A session YouTube forgets (404) starts again from byte 0, at most this many times. */
const MAX_SESSION_RESTARTS = 2;

/**
 * Each vendor step asks `ctx.freshCredential` for a token that stays valid at least this long, so
 * connections-core refreshes a token that ends sooner. Wider than core's own 5 minutes: a part is
 * sent with at most 10 minutes of the previous token left, never with a dead one.
 */
export const RENEW_SIGN_IN_WITHIN_MS = 10 * 60 * 1000;

const freshOptions = { minValidityMs: RENEW_SIGN_IN_WITHIN_MS };

/**
 * Publishes one video in steps: `check`, `start upload`, then `upload part <n>` until YouTube returns the video.
 * Every step reads the credential again inside the step (`freshCredentialOf`), so a part sent after
 * a long upload, or a step retry, carries a refreshed token. Step results are plain data. The session URI is a capability: it lives only in the step result and is
 * never logged.
 */
export async function publish(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<YoutubeSecret>,
): Promise<PublishResult> {
	const options = YoutubePostOptions.safeParse(input.options ?? {});
	if (!options.success) {
		throw new PermanentError({
			message: "The YouTube post options are not valid.",
			userMessage: "The YouTube post options are not valid.",
		});
	}
	const { video } = input;
	if (!Number.isSafeInteger(video.sizeBytes) || video.sizeBytes < 1) {
		throw new PermanentError({
			message: "The video has no bytes to upload.",
			userMessage: "The video is empty.",
		});
	}
	await ctx.step("check", () =>
		vendorCall(async () => {
			if (/[<>]/.test(input.caption)) {
				throw new PermanentError({
					message: "The caption has < or >.",
					userMessage:
						"YouTube does not accept < or > in the description. Remove them and schedule again.",
				});
			}
			if (
				video.durationSeconds > UNVERIFIED_MAX_SECONDS &&
				(await fetchIsLimitedChannel(
					ctx,
					(
						await freshCredentialOf(ctx, cred, freshOptions)
					).secret.accessToken,
				))
			) {
				throw new PermanentError({
					message: "The video is longer than the channel allows.",
					userMessage: LONG_UPLOAD_LIMIT_TEXT,
				});
			}
			return { ok: true as const };
		}),
	);
	const body = insertBodyOf(input.caption, options.data);

	const begin = async (tag: string) =>
		(
			await ctx.step(`start upload${tag}`, () =>
				vendorCall(async () => ({
					sessionUri: await startSession(
						ctx,
						(await freshCredentialOf(ctx, cred, freshOptions)).secret
							.accessToken,
						{
							body,
							video,
							notifySubscribers: options.data.notifySubscribers,
						},
					),
				})),
			)
		).sessionUri;

	let session = 1;
	let tag = "";
	let sessionUri = await begin(tag);
	let part = 1;
	const maxSteps = (Math.ceil(video.sizeBytes / PART_BYTES) * 2 + 2) * 3;
	for (let used = 0; used < maxSteps; used++) {
		const result = await ctx.step(`upload part ${part}${tag}`, () =>
			vendorCall(async () =>
				uploadPart(
					ctx,
					(await freshCredentialOf(ctx, cred, freshOptions)).secret.accessToken,
					{ sessionUri, video },
				),
			),
		);
		if (result.done) {
			return {
				externalPostId: result.videoId,
				url: videoUrlOf(result.videoId),
			};
		}
		if ("expired" in result) {
			if (session > MAX_SESSION_RESTARTS) {
				throw new PermanentError({
					message: "YouTube dropped the upload session again and again.",
					userMessage: "YouTube did not keep the upload session.",
				});
			}
			session++;
			tag = ` (session ${session})`;
			sessionUri = await begin(tag);
			part = 1;
			continue;
		}
		part++;
	}
	throw new PermanentError({
		message: "The upload did not finish after too many parts.",
		userMessage: "YouTube did not finish the upload.",
	});
}
