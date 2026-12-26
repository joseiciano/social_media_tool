import { z } from "zod";
import {
	madeForKidsOf,
	PRIVACY_STATUS,
	YOUTUBE_CATEGORY_ID,
	type YoutubePostOptions,
} from "./options";

/** The part of the `videos.insert` answer the adapter uses. Every other field is ignored. */
export const VideoResource = z.object({
	id: z.string().regex(/^[\w-]{1,64}$/),
});

export function videoUrlOf(videoId: string): string {
	return `https://www.youtube.com/watch?v=${videoId}`;
}

/**
 * The body of `videos.insert`. The caption is the description unchanged; privacy and the kids answer
 * come only from the validated options; the category is fixed.
 */
export function insertBodyOf(caption: string, options: YoutubePostOptions) {
	return {
		snippet: {
			title: options.title,
			description: caption,
			categoryId: YOUTUBE_CATEGORY_ID,
		},
		status: {
			privacyStatus: PRIVACY_STATUS[options.privacy],
			selfDeclaredMadeForKids: madeForKidsOf(options.madeForKids),
		},
	};
}
