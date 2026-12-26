import { z } from "zod";
import type { ProviderId } from "../contract/types";

/** What the Channels page can say after a sign-in. A closed list: the page never echoes the query string. */
export const ResultCode = z.enum([
	"connected",
	"cancelled",
	"already_connected",
	"not_configured",
	"expired",
	"failed",
	"no_accounts",
	"choose_accounts",
	"reconnected",
	"switched_to_api",
	"wrong_account",
	"invalid_request",
]);
export type ResultCode = z.infer<typeof ResultCode>;

export const ProviderIdSchema = z.enum([
	"linkedin",
	"x",
	"tiktok",
	"bluesky",
	"youtube",
	"fake",
	"buffer",
]);

const DISPLAY_NAMES: Record<ProviderId, string> = {
	linkedin: "LinkedIn",
	x: "X",
	tiktok: "TikTok",
	bluesky: "Bluesky",
	youtube: "YouTube",
	fake: "Fake",
	buffer: "Buffer",
};

export function providerDisplayName(provider: ProviderId): string {
	return DISPLAY_NAMES[provider];
}

export type ConnectOutcome = {
	code: ResultCode;
	provider?: ProviderId;
	/** `already_connected`: the profile that holds the account. */
	profileId?: string;
	/** `choose_accounts`: the stored list of accounts to pick from. */
	choiceId?: string;
	/** `reconnected`, `switched_to_api` and `wrong_account`: the channel on the card. The page reads its handle from the workspace's own channel list. */
	channelId?: string;
	/** `wrong_account`: the handle the user signed in as. Never part of the location: the web layer hands it over once, in a short-lived cookie. */
	signedInAs?: string;
};

export const CHANNELS_PATH = "/channels";

/** The only place the callback and the start route redirect to: `/channels` with a result code. */
export function resultLocation(outcome: ConnectOutcome): string {
	if (outcome.code === "choose_accounts" && outcome.choiceId) {
		return `${CHANNELS_PATH}?${new URLSearchParams({ choice: outcome.choiceId }).toString()}`;
	}
	const params = new URLSearchParams({ result: outcome.code });
	if (outcome.provider) params.set("provider", outcome.provider);
	if (outcome.profileId) params.set("in", outcome.profileId);
	if (outcome.channelId) params.set("channel", outcome.channelId);
	return `${CHANNELS_PATH}?${params.toString()}`;
}
