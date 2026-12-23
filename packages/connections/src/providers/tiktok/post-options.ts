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

const PRIVACY_LABELS: Record<string, string> = {
	PUBLIC_TO_EVERYONE: "Everyone",
	MUTUAL_FOLLOW_FRIENDS: "Friends",
	FOLLOWER_OF_CREATOR: "Followers",
	SELF_ONLY: "Only me",
};

const TURNED_OFF = "Turned off in your TikTok settings.";

/** Seconds as `m:ss`. */
export function formatDuration(seconds: number): string {
	const whole = Math.floor(seconds);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function privacyChoices(creator: CreatorInfo): PostOptionChoice[] {
	const seen = new Set<string>();
	const choices: PostOptionChoice[] = [];
	for (const value of creator.privacy_level_options ?? []) {
		const label = PRIVACY_LABELS[value];
		if (label === undefined || seen.has(value)) continue;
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
	const choices = privacyChoices(creator);
	if (choices.length === 0) {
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
		},
		interaction("allowComments", "Allow comments", creator.comment_disabled),
		interaction("allowDuet", "Allow Duet", creator.duet_disabled),
		interaction("allowStitch", "Allow Stitch", creator.stitch_disabled),
	];
}
