import { z } from "zod";
import type { PostOptionField } from "../../contract/types";

export const TITLE_MAX_LENGTH = 200;

export const LinkedinPostOptions = z.object({
	title: z
		.string()
		.refine(
			(value) => [...value].length <= TITLE_MAX_LENGTH,
			`The title can be up to ${TITLE_MAX_LENGTH} characters.`,
		)
		.optional(),
});
export type LinkedinPostOptions = z.infer<typeof LinkedinPostOptions>;

/** The only post option. Visibility is always `PUBLIC` and has no field. */
export const LINKEDIN_POST_OPTION_FIELDS: PostOptionField[] = [
	{
		type: "text",
		id: "title",
		label: "Title",
		help: `Optional. Up to ${TITLE_MAX_LENGTH} characters.`,
	},
];
