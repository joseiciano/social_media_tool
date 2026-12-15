import { z } from "zod";
import type { PostOptionField } from "../../contract/types";

export const TITLE_MAX_LENGTH = 100;

/** The video category the tool always sends: "People & Blogs". */
export const YOUTUBE_CATEGORY_ID = "22";

const Title = z
	.string({ error: "Enter a title." })
	.refine((value) => value.trim().length > 0, "Enter a title.")
	.refine(
		(value) => [...value].length <= TITLE_MAX_LENGTH,
		`The title can be up to ${TITLE_MAX_LENGTH} characters.`,
	)
	.refine((value) => !/[<>]/.test(value), "The title cannot contain < or >.");

export const YoutubePostOptions = z.object({
	title: Title,
	privacy: z.enum(["public", "unlisted", "private"], {
		error: "Choose Public, Unlisted or Private.",
	}),
	madeForKids: z.enum(["yes", "no"], {
		error: "Say whether the video is made for kids.",
	}),
	notifySubscribers: z.boolean().default(true),
});
export type YoutubePostOptions = z.infer<typeof YoutubePostOptions>;

/** The `privacyStatus` YouTube takes for each privacy choice. */
export const PRIVACY_STATUS = {
	public: "public",
	unlisted: "unlisted",
	private: "private",
} as const satisfies Record<YoutubePostOptions["privacy"], string>;

/** `madeForKids` is a yes/no choice in the composer and a boolean at YouTube. */
export function madeForKidsOf(choice: YoutubePostOptions["madeForKids"]) {
	return choice === "yes";
}

export const YOUTUBE_POST_OPTION_FIELDS: PostOptionField[] = [
	{
		type: "text",
		id: "title",
		label: "Title",
		help: `Up to ${TITLE_MAX_LENGTH} characters. The caption is the description.`,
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
			{ value: "yes", label: "Yes, made for kids" },
			{ value: "no", label: "No, not made for kids" },
		],
	},
	{
		type: "boolean",
		id: "notifySubscribers",
		label: "Notify subscribers",
		default: true,
	},
];
