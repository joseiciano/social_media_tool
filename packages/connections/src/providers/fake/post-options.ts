import { z } from "zod";
import type { PostOptionField } from "../../contract/types";
import type { FakePostOptionSet } from "./faults";

const DEFAULT_FIELDS: PostOptionField[] = [
	{
		type: "select",
		id: "visibility",
		label: "Visibility",
		choices: [
			{ value: "public", label: "Public" },
			{ value: "private", label: "Private" },
		],
		default: "public",
	},
];

const KITCHEN_SINK_FIELDS: PostOptionField[] = [
	{
		type: "notice",
		id: "intro",
		label: "Intro",
		text: "These options are a test set. Read the rules at",
		links: [
			{ text: "the Fake platform guide", href: "https://fake.invalid/guide" },
		],
		placement: "section",
	},
	{
		type: "text",
		id: "title",
		label: "Title",
		help: "Up to 100 characters.",
		required: true,
	},
	{
		type: "select",
		id: "privacy",
		label: "Privacy",
		required: true,
		choices: [
			{ value: "public", label: "Public" },
			{
				value: "friends",
				label: "Friends",
				disabled: true,
				disabledReason: "Friends posts are not available yet.",
			},
			{ value: "only-me", label: "Only me" },
		],
	},
	{
		type: "boolean",
		id: "allowComments",
		label: "Allow comments",
		default: true,
	},
	{
		type: "boolean",
		id: "duet",
		label: "Allow duets",
		disabled: true,
		disabledReason: "Duets are off for this account.",
	},
	{ type: "boolean", id: "commercial", label: "This post promotes a brand" },
	{
		type: "text",
		id: "brand",
		label: "Brand name",
		required: true,
		showWhen: { field: "commercial", equals: true },
	},
	{
		type: "notice",
		id: "brandNotice",
		label: "Brand notice",
		text: "Your post will be labelled as a paid partnership.",
		placement: "section",
		showWhen: { field: "commercial", equals: true },
	},
	{
		type: "notice",
		id: "terms",
		label: "Terms",
		text: "By posting you agree to the",
		links: [{ text: "Fake terms", href: "https://fake.invalid/terms" }],
		placement: "beforeSubmit",
	},
];

export function fakePostOptionFields(
	set: FakePostOptionSet,
): PostOptionField[] {
	return set === "kitchen-sink" ? KITCHEN_SINK_FIELDS : DEFAULT_FIELDS;
}

const KITCHEN_SINK_KEYS = [
	"title",
	"privacy",
	"allowComments",
	"duet",
	"commercial",
	"brand",
];

/**
 * One schema for every option set: all fields optional, each set's rules apply only when its fields are
 * present. It is not a union, so an error stays on the field the user must change.
 */
export const FakePostOptions = z
	.object({
		visibility: z.enum(["public", "private"]).default("public"),
		title: z.string().max(100).optional(),
		privacy: z.enum(["public", "friends", "only-me"]).optional(),
		allowComments: z.boolean().optional(),
		duet: z.boolean().optional(),
		commercial: z.boolean().optional(),
		brand: z.string().max(100).optional(),
	})
	.superRefine((value, ctx) => {
		const record: Record<string, unknown> = value;
		if (!KITCHEN_SINK_KEYS.some((key) => record[key] !== undefined)) return;
		if (value.title === undefined || value.title.trim() === "") {
			ctx.addIssue({
				code: "custom",
				path: ["title"],
				message: "Enter a title.",
			});
		}
		if (value.privacy === undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["privacy"],
				message: "Choose who can see this.",
			});
		}
		if (value.privacy === "friends") {
			ctx.addIssue({
				code: "custom",
				path: ["privacy"],
				message: "Friends posts are not available yet.",
			});
		}
		if (value.commercial === true) {
			if (value.brand === undefined || value.brand.trim() === "") {
				ctx.addIssue({
					code: "custom",
					path: ["brand"],
					message: "Enter the brand name.",
				});
			}
			if (value.privacy === "only-me") {
				ctx.addIssue({
					code: "custom",
					path: ["privacy"],
					message: "Branded content cannot be private.",
				});
			}
		}
	});
