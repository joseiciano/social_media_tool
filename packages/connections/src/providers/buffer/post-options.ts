import { z } from "zod";
import type { PlatformId, PostOptionField } from "../../contract/types";

export const YOUTUBE_TITLE_MAX_LENGTH = 100;

const Title = z
	.string({ error: "Enter a title." })
	.refine((value) => value.trim().length > 0, "Enter a title.")
	.refine(
		(value) => [...value].length <= YOUTUBE_TITLE_MAX_LENGTH,
		`The title can be up to ${YOUTUBE_TITLE_MAX_LENGTH} characters.`,
	);

/** `type` defaults to a Short, as the fields say. `categoryId` 22 is sent by publish, not asked. */
export const BufferYoutubeOptions = z.object({
	title: Title,
	privacy: z.enum(["public", "unlisted", "private"], {
		error: "Choose Public, Unlisted or Private.",
	}),
	madeForKids: z.enum(["yes", "no"], {
		error: "Say whether the video is made for kids.",
	}),
	type: z.enum(["short", "regular"]).default("short"),
});
export type BufferYoutubeOptions = z.infer<typeof BufferYoutubeOptions>;

export const BufferTiktokOptions = z
	.object({ isAiGenerated: z.boolean().default(false) })
	.prefault({});
export type BufferTiktokOptions = z.infer<typeof BufferTiktokOptions>;

const NoOptions = z.object({}).strict().optional();

const YOUTUBE_FIELDS: PostOptionField[] = [
	{
		type: "text",
		id: "title",
		label: "Title",
		help: `Up to ${YOUTUBE_TITLE_MAX_LENGTH} characters. The caption is the description.`,
		required: true,
	},
	{
		type: "select",
		id: "privacy",
		label: "Privacy",
		required: true,
		choices: [
			{ value: "public", label: "Public" },
			{ value: "unlisted", label: "Unlisted" },
			{ value: "private", label: "Private" },
		],
	},
	{
		type: "select",
		id: "madeForKids",
		label: "Made for kids",
		help: "YouTube requires an answer for every video.",
		required: true,
		choices: [
			{ value: "yes", label: "Yes, it is made for kids" },
			{ value: "no", label: "No, it is not" },
		],
	},
	{
		type: "select",
		id: "type",
		label: "Type",
		default: "short",
		choices: [
			{ value: "short", label: "Short" },
			{ value: "regular", label: "Regular video" },
		],
	},
];

const TIKTOK_FIELDS: PostOptionField[] = [
	{
		type: "boolean",
		id: "isAiGenerated",
		label: "AI-generated content",
		help: "Turn on when the video is made or changed with AI.",
		default: false,
	},
];

/** The fields Buffer asks for a post to this platform. A fresh copy each call. */
export function postOptionFields(platform: PlatformId): PostOptionField[] {
	if (platform === "youtube") return structuredClone(YOUTUBE_FIELDS);
	if (platform === "tiktok") return structuredClone(TIKTOK_FIELDS);
	return [];
}

export function bufferPostOptionsSchema(platform: PlatformId): z.ZodType {
	if (platform === "youtube") return BufferYoutubeOptions;
	if (platform === "tiktok") return BufferTiktokOptions;
	return NoOptions;
}
