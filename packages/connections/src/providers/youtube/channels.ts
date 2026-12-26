import { z } from "zod";
import type { AccountCandidate, AdapterCtx } from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	CHANNELS_URL,
	googleFetch,
	parseGoogle,
	typedErrorOfResponse,
} from "./google";

const ChannelList = z.object({
	items: z
		.array(
			z.object({
				id: z.string().min(1),
				snippet: z.object({
					title: z.string().default(""),
					customUrl: z.string().optional(),
				}),
			}),
		)
		.optional(),
});

export type YoutubeChannelInfo = {
	channelId: string;
	handle: string;
	displayName: string;
};

/** The channel the token belongs to: Google's `mine=true` returns only the channel the user chose. */
export async function fetchMyChannel(
	ctx: AdapterCtx,
	accessToken: string,
	options: { connecting: boolean },
): Promise<YoutubeChannelInfo> {
	const url = new URL(CHANNELS_URL);
	url.searchParams.set("part", "id,snippet,status");
	url.searchParams.set("mine", "true");
	const response = await googleFetch(ctx, url.toString(), {
		headers: { authorization: `Bearer ${accessToken}` },
	});
	if (!response.ok) throw await typedErrorOfResponse(response, options);
	const [channel] = (await parseGoogle(response, ChannelList)).items ?? [];
	if (!channel) {
		throw new PermanentError({
			message: "The Google account has no YouTube channel.",
			userMessage:
				"This Google account has no YouTube channel. Create one on YouTube and try again.",
		});
	}
	const title = channel.snippet.title.trim();
	const handle = channel.snippet.customUrl?.trim() || title || channel.id;
	return {
		channelId: channel.id,
		handle,
		displayName: title || handle,
	};
}

export function candidateOf(channel: YoutubeChannelInfo): AccountCandidate {
	return {
		platform: "youtube",
		externalAccountId: channel.channelId,
		vendorChannelId: channel.channelId,
		handle: channel.handle,
		displayName: channel.displayName,
	};
}
