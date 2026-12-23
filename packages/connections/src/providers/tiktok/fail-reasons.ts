import type { AdapterCtx } from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	type TypedError,
} from "../../errors";
import { plainReason } from "./tiktok-api";

const CHECK_TIKTOK = "Check TikTok before you retry.";

export const PROCESSING_TIMEOUT = `TikTok did not finish processing this video within an hour. ${CHECK_TIKTOK}`;

const SENTENCES: Record<string, string> = {
	file_format_check_failed:
		"TikTok could not read this video file. Use an MP4, MOV or WebM file with H.264, H.265, VP8 or VP9 video.",
	duration_check_failed:
		"TikTok did not accept the length of this video. Check the length your TikTok account allows.",
	frame_rate_check_failed:
		"TikTok did not accept the frame rate of this video. Use a frame rate from 23 to 60 frames per second.",
	picture_size_check_failed:
		"TikTok did not accept the picture size of this video. Use a size from 360 to 4096 pixels on each side.",
	publish_cancelled: "The post was cancelled on TikTok.",
	spam_risk_too_many_posts:
		"TikTok's daily post limit for this account is reached. Try again tomorrow.",
	spam_risk_user_banned_from_posting:
		"TikTok has restricted posting for this account.",
	spam_risk_text:
		"TikTok flagged the caption of this post as spam. Change the caption and schedule again.",
	spam_risk: "TikTok flagged this post as spam. Check TikTok before you retry.",
	internal: `TikTok had an internal error. ${CHECK_TIKTOK}`,
};

const GENERIC_SPAM_RISK =
	"TikTok flagged this post as a spam risk. Check TikTok before you retry.";
const GENERIC = `TikTok did not publish this video. ${CHECK_TIKTOK}`;

/** The typed error of a `FAILED` status and its `fail_reason`. TikTok's own text never reaches the user. */
export function failureOfReason(
	ctx: AdapterCtx,
	reason: string | undefined,
): TypedError {
	if (reason === "auth_removed") {
		return new ReconnectNeededError({
			message: "TikTok says the user removed the app's access.",
		});
	}
	const known =
		reason && Object.hasOwn(SENTENCES, reason) ? SENTENCES[reason] : undefined;
	if (known) {
		return new PermanentError({
			message: `TikTok failed the post: ${reason}.`,
			userMessage: known,
		});
	}
	ctx.log("tiktok_fail_reason_unknown", {
		reason: plainReason(reason),
	});
	return new PermanentError({
		message: `TikTok failed the post: ${plainReason(reason)}.`,
		userMessage: reason?.startsWith("spam_risk") ? GENERIC_SPAM_RISK : GENERIC,
	});
}
