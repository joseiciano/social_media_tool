import { z } from "zod";
import type { AdapterCtx, Cred } from "../../contract/types";
import { PermanentError, RetryableError, type TypedError } from "../../errors";
import type { TikTokSecret } from "./secret";
import {
	bearerAuthorization,
	CREATOR_INFO_URL,
	callTikTok,
	plainReason,
} from "./tiktok-api";

export const CreatorInfoAnswer = z.object({
	data: z.object({
		creator_nickname: z.string().optional(),
		creator_username: z.string().optional(),
		privacy_level_options: z.array(z.string()).optional(),
		comment_disabled: z.boolean().optional(),
		duet_disabled: z.boolean().optional(),
		stitch_disabled: z.boolean().optional(),
		max_video_post_duration_sec: z.number().positive(),
	}),
});

export type CreatorInfo = z.infer<typeof CreatorInfoAnswer>["data"];

export const NO_PRIVACY_OPTIONS =
	"TikTok does not offer any way to post for this account right now.";
const CANNOT_POST = "TikTok does not allow this account to post right now.";

const POSTING_REFUSALS: Record<string, string> = {
	spam_risk_user_banned_from_posting:
		"TikTok has restricted posting for this account.",
	spam_risk_too_many_posts:
		"TikTok's daily post limit for this account is reached. Try again tomorrow.",
	reached_active_user_cap:
		"TikTok's daily limit of posting users for this app is reached. Try again tomorrow.",
};

/**
 * The typed error of a failed `creator_info` answer, or undefined when the shared mapping fits (401 and
 * `access_token_invalid` -> reconnect, 429 and 5xx -> retry). Any other code is a `PermanentError` with a fixed
 * sentence; TikTok's own text never reaches the user. The code goes to the log. Ticket 05 reuses this for `publish`.
 */
export function creatorInfoErrorOf(
	ctx: AdapterCtx,
	response: Response,
	reason: string | undefined,
): TypedError | undefined {
	if (
		response.status === 401 ||
		response.status === 429 ||
		response.status >= 500 ||
		reason === "access_token_invalid" ||
		reason === "rate_limit_exceeded"
	) {
		return undefined;
	}
	const known =
		reason && Object.hasOwn(POSTING_REFUSALS, reason)
			? POSTING_REFUSALS[reason]
			: undefined;
	if (known) {
		return new PermanentError({
			message: `TikTok refused creator info: ${reason}.`,
			userMessage: known,
		});
	}
	ctx.log("tiktok_creator_info_refused", {
		status: response.status,
		code: plainReason(reason),
	});
	return new PermanentError({
		message: `TikTok refused creator info with status ${response.status}.`,
		userMessage: CANNOT_POST,
	});
}

const SECONDS_PER_DAY = 86_400;

/** Seconds from `now` to the next midnight UTC (at least 1). */
export function secondsUntilMidnightUtc(now: Date): number {
	const seconds =
		now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds();
	return Math.max(1, SECONDS_PER_DAY - seconds);
}

/**
 * One `creator_info` call. Throws a typed error when the creator cannot post. With `activeUserCapWaits` (publish),
 * the app's daily cap of posting users is a `RetryableError` that waits until midnight UTC, with an operator log;
 * the composer keeps it a `PermanentError`.
 */
export async function queryCreatorInfo(
	ctx: AdapterCtx,
	cred: Cred<TikTokSecret>,
	options: { activeUserCapWaits?: boolean } = {},
): Promise<CreatorInfo> {
	const answer = await callTikTok(
		ctx,
		{
			url: CREATOR_INFO_URL,
			method: "POST",
			headers: {
				authorization: bearerAuthorization(cred.secret.accessToken),
				"content-type": "application/json; charset=UTF-8",
			},
			body: "{}",
		},
		CreatorInfoAnswer,
		(response, reason) => {
			if (options.activeUserCapWaits && reason === "reached_active_user_cap") {
				ctx.log("tiktok_active_user_cap", { status: response.status });
				return new RetryableError({
					message:
						"TikTok's daily limit of posting users for this app is reached.",
					retryAfterSeconds: secondsUntilMidnightUtc(ctx.now()),
				});
			}
			return creatorInfoErrorOf(ctx, response, reason);
		},
	);
	return answer.data;
}
