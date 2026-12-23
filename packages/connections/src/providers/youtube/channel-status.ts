import { z } from "zod";
import type { AdapterCtx } from "../../contract/types";
import {
	CHANNELS_URL,
	googleFetch,
	parseGoogle,
	typedErrorOfResponse,
} from "./google";

/** Videos up to this long upload on every channel; a longer one needs a verified channel. */
export const UNVERIFIED_MAX_SECONDS = 15 * 60;

export const VERIFY_URL = "https://www.youtube.com/verify";

export const LONG_UPLOAD_LIMIT_TEXT =
	"This YouTube channel can upload videos up to 15 minutes. Verify the channel at youtube.com/verify, then try again.";

const StatusList = z.object({
	items: z
		.array(
			z.object({
				status: z
					.object({ longUploadsStatus: z.string().optional() })
					.optional(),
			}),
		)
		.optional(),
});

/**
 * Whether the channel is limited to 15-minute videos. Only a `longUploadsStatus` that is present and
 * not `allowed` limits it: an absent field counts as allowed (the channel may be old or the field
 * may be left out), so the check never blocks a channel on a missing answer.
 */
export async function fetchIsLimitedChannel(
	ctx: AdapterCtx,
	accessToken: string,
): Promise<boolean> {
	const url = new URL(CHANNELS_URL);
	url.searchParams.set("part", "status");
	url.searchParams.set("mine", "true");
	const response = await googleFetch(ctx, url.toString(), {
		headers: { authorization: `Bearer ${accessToken}` },
	});
	if (!response.ok) {
		throw await typedErrorOfResponse(response, {
			connecting: false,
			now: ctx.now(),
		});
	}
	const status = (await parseGoogle(response, StatusList)).items?.[0]?.status
		?.longUploadsStatus;
	return status !== undefined && status !== "allowed";
}
