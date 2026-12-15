import { z } from "zod";
import type { PostOptionField } from "../../contract/types";

export const ALT_TEXT_MAX_LENGTH = 1000;

export const BlueskyPostOptions = z.object({
	altText: z
		.string()
		.max(
			ALT_TEXT_MAX_LENGTH,
			`Alt text can be up to ${ALT_TEXT_MAX_LENGTH} characters.`,
		)
		.optional(),
});
export type BlueskyPostOptions = z.infer<typeof BlueskyPostOptions>;

export const BLUESKY_POST_OPTION_FIELDS: PostOptionField[] = [
	{
		type: "text",
		id: "altText",
		label: "Alt text",
		help: `Describes the video for people who cannot see it. Up to ${ALT_TEXT_MAX_LENGTH} characters.`,
	},
];
