import type { AdapterCtx } from "../../contract/types";
import { PermanentError, RetryableError, type TypedError } from "../../errors";
import { secondsUntilMidnightUtc } from "./creator-info";

export const PRIVATE_ONLY =
	"Set your TikTok account to private, then retry. TikTok allows only private accounts until it approves this app.";
export const DAILY_POST_LIMIT =
	"TikTok's daily post limit for this account is reached. Try again tomorrow.";

/**
 * The typed error of a failed init or status answer, or undefined when the shared mapping fits (401 and
 * `access_token_invalid` -> reconnect, 429 with `Retry-After` or 60 s and 5xx -> retry). TikTok's own text never
 * reaches the user.
 */
export function publishErrorOf(
	ctx: AdapterCtx,
	response: Response,
	reason: string | undefined,
): TypedError | undefined {
	if (reason === "unaudited_client_can_only_post_to_private_accounts") {
		return new PermanentError({
			message: "TikTok allows only private accounts for this app.",
			userMessage: PRIVATE_ONLY,
		});
	}
	if (reason === "spam_risk_too_many_posts") {
		return new PermanentError({
			message: "TikTok's daily post limit for this account is reached.",
			userMessage: DAILY_POST_LIMIT,
		});
	}
	if (reason === "reached_active_user_cap") {
		ctx.log("tiktok_active_user_cap", { status: response.status, reason });
		return new RetryableError({
			message: "TikTok's daily limit of posting users for this app is reached.",
			retryAfterSeconds: secondsUntilMidnightUtc(ctx.now()),
		});
	}
	return undefined;
}
