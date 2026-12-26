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
import { planChunks, uploadChunk } from "./chunks";
import { queryCreatorInfo } from "./creator-info";
import { publishErrorOf } from "./errors";
import { PROCESSING_TIMEOUT } from "./fail-reasons";
import { formatDuration, PRIVACY_LABELS } from "./post-options";
import { TikTokPostOptions } from "./post-options-schema";
import type { TikTokSecret } from "./secret";
import { fetchStatus, statusChecksAllowed, statusWaitSeconds } from "./status";
import { bearerAuthorization, callTikTok, INIT_URL } from "./tiktok-api";

/** A token for a step that sends one: the sign-in may have been renewed since `publish` started. */
const FRESH = { minValidityMs: 10 * 60 * 1000 };

const InitAnswer = z.object({
	data: z.object({
		publish_id: z.string().min(1),
		upload_url: z.string().min(1),
	}),
});

/**
 * Runs one vendor step body: a typed error leaves as it is, anything else is a read failure, or an unknown outcome
 * for the one step that creates.
 */
async function vendorCall<T>(
	creates: boolean,
	call: () => Promise<T>,
): Promise<T> {
	try {
		return await call();
	} catch (error) {
		throw classifyError(error, { creates });
	}
}

/** A TikTok handle holds letters, digits, dots and underscores; a display name used as a fallback does not make a link. */
function postUrlOf(username: string, postId: string): string | null {
	return /^[A-Za-z0-9._]{1,40}$/.test(username)
		? `https://www.tiktok.com/@${username}/video/${postId}`
		: null;
}

function invalidOptions(): PermanentError {
	return new PermanentError({
		message: "The TikTok post options are not valid.",
		userMessage: "The TikTok post options are not valid.",
	});
}

/**
 * Publishes one video to TikTok in steps: `creator`, `init`, `upload chunk <n>`, then `status <n>` after each wait.
 * Every step that sends a token reads the credential again inside the step. Step results are plain data. The
 * `upload_url` lives only in the `init` result and is never logged.
 */
export async function publish(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<TikTokSecret>,
): Promise<PublishResult> {
	const parsed = TikTokPostOptions.safeParse(input.options ?? {});
	if (!parsed.success) throw invalidOptions();
	const options = parsed.data;
	const { video } = input;
	if (!Number.isSafeInteger(video.sizeBytes) || video.sizeBytes < 1) {
		throw new PermanentError({
			message: "The video has no bytes to upload.",
			userMessage: "The video is empty.",
		});
	}

	const interactions = await ctx.step("creator", () =>
		vendorCall(false, async () => {
			if (ctx.env.TIKTOK_AUDITED !== "1" && options.privacy !== "SELF_ONLY") {
				throw new PermanentError({
					message: "TikTok has not approved this app for public posts.",
					userMessage:
						"TikTok has not approved this app for public posts yet. Pick Only me and schedule again.",
				});
			}
			const fresh = await freshCredentialOf(ctx, cred, FRESH);
			const creator = await queryCreatorInfo(ctx, fresh, {
				activeUserCapWaits: true,
			});
			if (!(creator.privacy_level_options ?? []).includes(options.privacy)) {
				throw new PermanentError({
					message: "TikTok no longer offers the chosen privacy.",
					userMessage: `TikTok no longer offers ${PRIVACY_LABELS[options.privacy] ?? options.privacy} for this account. Pick another visibility and schedule again.`,
				});
			}
			if (video.durationSeconds > creator.max_video_post_duration_sec) {
				throw new PermanentError({
					message: "The video is longer than the creator may post.",
					userMessage: `This video is longer than your TikTok account allows (max ${formatDuration(creator.max_video_post_duration_sec)}).`,
				});
			}
			const sent = (
				name: "comment" | "duet" | "stitch",
				wanted: boolean,
				disabled: boolean | undefined,
			): boolean => {
				if (wanted && disabled) {
					ctx.log("tiktok_interaction_forced_off", { interaction: name });
					return false;
				}
				return wanted;
			};
			return {
				allowComments: sent(
					"comment",
					options.allowComments,
					creator.comment_disabled,
				),
				allowDuet: sent("duet", options.allowDuet, creator.duet_disabled),
				allowStitch: sent(
					"stitch",
					options.allowStitch,
					creator.stitch_disabled,
				),
			};
		}),
	);

	const plan = planChunks(video.sizeBytes);
	const started = await ctx.step("init", async () => {
		const fresh = await vendorCall(false, () =>
			freshCredentialOf(ctx, cred, FRESH),
		);
		return vendorCall(true, async () => {
			const answer = await callTikTok(
				ctx,
				{
					url: INIT_URL,
					method: "POST",
					headers: {
						authorization: bearerAuthorization(fresh.secret.accessToken),
						"content-type": "application/json; charset=UTF-8",
					},
					body: JSON.stringify({
						post_info: {
							title: input.caption,
							privacy_level: options.privacy,
							disable_comment: !interactions.allowComments,
							disable_duet: !interactions.allowDuet,
							disable_stitch: !interactions.allowStitch,
							brand_content_toggle:
								options.commercialContent && options.brandedContent,
							brand_organic_toggle:
								options.commercialContent && options.ownBrand,
						},
						source_info: {
							source: "FILE_UPLOAD",
							video_size: video.sizeBytes,
							chunk_size: plan.chunkSize,
							total_chunk_count: plan.totalChunks,
						},
					}),
					creates: true,
				},
				InitAnswer,
				(response, reason) =>
					response.status >= 500
						? new UnknownOutcomeError({
								message:
									"TikTok answered the init request with a server error.",
							})
						: publishErrorOf(ctx, response, reason),
			);
			return {
				publishId: answer.data.publish_id,
				uploadUrl: answer.data.upload_url,
			};
		});
	});

	for (let n = 1; n <= plan.totalChunks; n++) {
		await ctx.step(`upload chunk ${n}`, () =>
			vendorCall(false, () =>
				uploadChunk(ctx, {
					uploadUrl: started.uploadUrl,
					video,
					plan,
					n,
				}),
			),
		);
	}

	const checks = statusChecksAllowed();
	for (let n = 1; n <= checks; n++) {
		await ctx.sleep(`status wait ${n}`, statusWaitSeconds(n));
		const result = await ctx.step(`status ${n}`, () =>
			vendorCall(false, async () => {
				const fresh = await freshCredentialOf(ctx, cred, FRESH);
				return fetchStatus(ctx, fresh.secret.accessToken, started.publishId);
			}),
		);
		if (result.state === "complete") {
			return result.postId
				? {
						externalPostId: result.postId,
						url: postUrlOf(cred.secret.username, result.postId),
					}
				: { externalPostId: `publish:${started.publishId}`, url: null };
		}
	}
	throw new PermanentError({
		message: "TikTok did not finish processing within an hour.",
		userMessage: PROCESSING_TIMEOUT,
	});
}
