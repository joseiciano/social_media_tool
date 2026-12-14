import { z } from "zod";
import type { PostOptionField } from "../../contract/types";
import { PermanentError } from "../../errors";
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

const TIKTOK_PRIVACY = [
	"PUBLIC_TO_EVERYONE",
	"MUTUAL_FOLLOW_FRIENDS",
	"SELF_ONLY",
] as const;

const TIKTOK_ONLY_KEYS = [
	"allowDuet",
	"allowStitch",
	"commercialContent",
	"ownBrand",
	"brandedContent",
];

const TIKTOK_FIELDS: PostOptionField[] = [
	{
		type: "notice",
		id: "creator",
		label: "Account",
		text: "Posting to Fake Creator",
		placement: "section",
	},
	{
		type: "notice",
		id: "maxDuration",
		label: "Length",
		text: "Your TikTok account can post videos up to 3:00.",
		placement: "section",
	},
	{
		type: "select",
		id: "privacy",
		label: "Who can watch this video",
		required: true,
		choices: [
			{ value: "PUBLIC_TO_EVERYONE", label: "Everyone" },
			{ value: "MUTUAL_FOLLOW_FRIENDS", label: "Friends" },
			{ value: "SELF_ONLY", label: "Only me" },
		],
	},
	{ type: "boolean", id: "allowComments", label: "Allow comments" },
	{
		type: "boolean",
		id: "allowDuet",
		label: "Allow Duet",
		disabled: true,
		disabledReason: "Turned off in your TikTok settings.",
	},
	{ type: "boolean", id: "allowStitch", label: "Allow Stitch" },
	{
		type: "boolean",
		id: "commercialContent",
		label: "Content disclosure setting",
		help: "Indicate whether this content promotes yourself, a brand, product or service.",
	},
	{
		type: "boolean",
		id: "ownBrand",
		label: "Your brand",
		help: "You are promoting yourself or your own business. Your video will be labeled as 'Promotional content'.",
		showWhen: { field: "commercialContent", equals: true },
	},
	{
		type: "boolean",
		id: "brandedContent",
		label: "Branded content",
		help: "You are promoting another brand or a third party. Your video will be labeled as 'Paid partnership'.",
		showWhen: { field: "commercialContent", equals: true },
	},
	{
		type: "notice",
		id: "processing",
		label: "Processing",
		text: "After you publish, it may take a few minutes for your video to process and be visible on your profile.",
		placement: "section",
	},
	{
		type: "notice",
		id: "consentMusic",
		label: "Consent",
		text: "By posting, you agree to TikTok's",
		links: [
			{
				text: "Music Usage Confirmation",
				href: "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en",
			},
		],
		placement: "beforeSubmit",
		showWhen: { field: "brandedContent", equals: false },
	},
	{
		type: "notice",
		id: "consentBranded",
		label: "Consent",
		text: "By posting, you agree to TikTok's",
		links: [
			{
				text: "Branded Content Policy",
				href: "https://www.tiktok.com/legal/page/global/bc-policy/en",
			},
			{
				text: "Music Usage Confirmation",
				href: "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en",
			},
		],
		placement: "beforeSubmit",
		showWhen: { field: "brandedContent", equals: true },
	},
];

export const TIKTOK_BLOCKED_MESSAGE =
	"TikTok has restricted posting for this account.";

export function fakePostOptionFields(
	set: FakePostOptionSet,
): PostOptionField[] {
	if (set === "tiktok-blocked") {
		throw new PermanentError({
			message: "fake tiktok creator cannot post",
			userMessage: TIKTOK_BLOCKED_MESSAGE,
		});
	}
	if (set === "tiktok") return TIKTOK_FIELDS;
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
		privacy: z
			.enum(["public", "friends", "only-me", ...TIKTOK_PRIVACY])
			.optional(),
		allowComments: z.boolean().optional(),
		duet: z.boolean().optional(),
		commercial: z.boolean().optional(),
		brand: z.string().max(100).optional(),
		allowDuet: z.boolean().optional(),
		allowStitch: z.boolean().optional(),
		commercialContent: z.boolean().optional(),
		ownBrand: z.boolean().optional(),
		brandedContent: z.boolean().optional(),
	})
	.superRefine((value, ctx) => {
		const record: Record<string, unknown> = value;
		const tiktok =
			TIKTOK_ONLY_KEYS.some((key) => record[key] !== undefined) ||
			(value.privacy !== undefined &&
				(TIKTOK_PRIVACY as readonly string[]).includes(value.privacy));
		if (tiktok) {
			if (
				value.commercialContent === true &&
				value.ownBrand !== true &&
				value.brandedContent !== true
			) {
				ctx.addIssue({
					code: "custom",
					path: ["commercialContent"],
					message:
						"You need to indicate if your content promotes yourself, a third party, or both.",
				});
			}
			if (value.privacy === undefined) {
				ctx.addIssue({
					code: "custom",
					path: ["privacy"],
					message: "Choose who can see this.",
				});
			}
			if (
				value.commercialContent === true &&
				value.brandedContent === true &&
				value.privacy === "SELF_ONLY"
			) {
				ctx.addIssue({
					code: "custom",
					path: ["privacy"],
					message: "Branded content cannot be private.",
				});
			}
			return;
		}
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
