import type {
	AdapterCtx,
	ChannelRef,
	Cred,
	PostOptionChoice,
	PostOptionField,
} from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	type CreatorInfo,
	NO_PRIVACY_OPTIONS,
	queryCreatorInfo,
} from "./creator-info";
import type { TikTokSecret } from "./secret";

export const PRIVACY_LABELS: Record<string, string> = {
	PUBLIC_TO_EVERYONE: "Everyone",
	MUTUAL_FOLLOW_FRIENDS: "Friends",
	FOLLOWER_OF_CREATOR: "Followers",
	SELF_ONLY: "Only me",
};

const TURNED_OFF = "Turned off in your TikTok settings.";

const MUSIC_USAGE_URL =
	"https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
const BRANDED_CONTENT_POLICY_URL =
	"https://www.tiktok.com/legal/page/global/bc-policy/en";

const UNAUDITED_NOTICE =
	"TikTok has not approved this app for public posts yet. Posts are visible only to you, and your TikTok account must be set to private.";
const UNAUDITED_NO_PRIVATE_REASON =
	"TikTok has not approved this app for public posts yet, and your TikTok account does not offer Only me.";
const UNAUDITED_BRANDED_REASON =
	"Branded content must be public, and TikTok has not approved this app for public posts yet.";

/** Seconds as `m:ss`. */
export function formatDuration(seconds: number): string {
	const whole = Math.floor(seconds);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function privacyChoices(
	creator: CreatorInfo,
	audited: boolean,
): PostOptionChoice[] {
	const seen = new Set<string>();
	const choices: PostOptionChoice[] = [];
	for (const value of creator.privacy_level_options ?? []) {
		const label = PRIVACY_LABELS[value];
		if (label === undefined || seen.has(value)) continue;
		if (!audited && value !== "SELF_ONLY") continue;
		seen.add(value);
		choices.push({ value, label });
	}
	return choices;
}

function interaction(
	id: string,
	label: string,
	turnedOff: boolean | undefined,
): PostOptionField {
	return {
		type: "boolean",
		id,
		label,
		default: false,
		...(turnedOff ? { disabled: true, disabledReason: TURNED_OFF } : {}),
	};
}

/** The TikTok section of the composer, from a fresh `creator_info` call. */
export async function describePostOptions(
	ctx: AdapterCtx,
	_channel: ChannelRef,
	cred: Cred<TikTokSecret>,
): Promise<PostOptionField[]> {
	const creator = await queryCreatorInfo(ctx, cred);
	const audited = ctx.env.TIKTOK_AUDITED === "1";
	const choices = privacyChoices(creator, audited);
	if (privacyChoices(creator, true).length === 0) {
		throw new PermanentError({
			message: "TikTok offered no privacy option.",
			userMessage: NO_PRIVACY_OPTIONS,
		});
	}
	const nickname =
		creator.creator_nickname ||
		creator.creator_username ||
		"your TikTok account";
	return [
		...(audited
			? []
			: [
					{
						type: "notice" as const,
						id: "unaudited",
						label: "Private posts",
						text: UNAUDITED_NOTICE,
						placement: "section" as const,
					},
				]),
		{
			type: "notice",
			id: "creator",
			label: "Account",
			text: `Posting to ${nickname}`,
			placement: "section",
		},
		{
			type: "notice",
			id: "maxDuration",
			label: "Length",
			text: `Your TikTok account can post videos up to ${formatDuration(creator.max_video_post_duration_sec)}.`,
			placement: "section",
		},
		{
			type: "select",
			id: "privacy",
			label: "Who can watch this video",
			required: true,
			choices,
			...(choices.length === 0
				? { disabledReason: UNAUDITED_NO_PRIVATE_REASON }
				: {}),
		},
		interaction("allowComments", "Allow comments", creator.comment_disabled),
		interaction("allowDuet", "Allow Duet", creator.duet_disabled),
		interaction("allowStitch", "Allow Stitch", creator.stitch_disabled),
		{
			type: "boolean",
			id: "commercialContent",
			label: "Content disclosure setting",
			help: "Indicate whether this content promotes yourself, a brand, product or service.",
			default: false,
		},
		{
			type: "boolean",
			id: "ownBrand",
			label: "Your brand",
			help: "You are promoting yourself or your own business. Your video will be labeled as 'Promotional content'.",
			default: false,
			showWhen: { field: "commercialContent", equals: true },
		},
		{
			type: "boolean",
			id: "brandedContent",
			label: "Branded content",
			help: "You are promoting another brand or a third party. Your video will be labeled as 'Paid partnership'.",
			default: false,
			showWhen: { field: "commercialContent", equals: true },
			...(audited
				? {}
				: { disabled: true, disabledReason: UNAUDITED_BRANDED_REASON }),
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
			text: "By posting, you agree to TikTok's Music Usage Confirmation.",
			links: [{ text: "Music Usage Confirmation", href: MUSIC_USAGE_URL }],
			placement: "beforeSubmit",
			showWhen: { field: "brandedContent", equals: false },
		},
		{
			type: "notice",
			id: "consentBranded",
			label: "Consent",
			text: "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation.",
			links: [
				{ text: "Branded Content Policy", href: BRANDED_CONTENT_POLICY_URL },
				{ text: "Music Usage Confirmation", href: MUSIC_USAGE_URL },
			],
			placement: "beforeSubmit",
			showWhen: { field: "brandedContent", equals: true },
		},
	];
}
