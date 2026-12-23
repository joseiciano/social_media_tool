import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
} from "./authorize";
import {
	fetchIsLimitedChannel,
	LONG_UPLOAD_LIMIT_TEXT,
	VERIFY_URL,
} from "./channel-status";
import { fetchAccountMetrics, fetchPostMetrics } from "./metrics";
import { YOUTUBE_POST_OPTION_FIELDS, YoutubePostOptions } from "./options";
import { publish } from "./publish";
import { refresh } from "./refresh";
import { revoke } from "./revoke";
import { countYoutubeCaption, YOUTUBE_VIDEO_RULES } from "./rules";
import { YoutubeSecret } from "./secret";

export const youtubeAdapter = {
	id: "youtube",
	displayName: "YouTube",
	platforms: ["youtube"],
	secretSchema: YoutubeSecret,
	isConfigured: (env) =>
		Boolean(env.YOUTUBE_CLIENT_ID) && Boolean(env.YOUTUBE_CLIENT_SECRET),
	capabilities: {
		metrics: true,
		deletePost: false,
		revoke: true,
		refresh: true,
	},

	beginAuthorization: (ctx, input) => beginAuthorization(ctx, input),

	completeAuthorization: (ctx, input) => completeAuthorization(ctx, input),

	listAccounts: (ctx, cred, platform) => listAccounts(ctx, cred, platform),

	refresh: (ctx, cred) => refresh(ctx, cred),

	revoke: (ctx, cred) => revoke(ctx, cred),

	videoRules: (_platform: PlatformId) => YOUTUBE_VIDEO_RULES,

	countCaption: (_platform: PlatformId, text: string) =>
		countYoutubeCaption(text),

	async describePostOptions(ctx, _channel, cred) {
		const limited = await fetchIsLimitedChannel(ctx, cred.secret.accessToken);
		if (!limited) return YOUTUBE_POST_OPTION_FIELDS;
		return [
			...YOUTUBE_POST_OPTION_FIELDS,
			{
				type: "notice",
				id: "longUploadLimit",
				label: "Video length limit",
				text: LONG_UPLOAD_LIMIT_TEXT,
				links: [{ text: "Verify your channel", href: VERIFY_URL }],
				placement: "section",
			},
		];
	},

	postOptionsSchema: (_platform: PlatformId) => YoutubePostOptions,

	publish: (ctx, input, cred) => publish(ctx, input, cred),

	fetchPostMetrics: (ctx, cred, _channel, externalPostIds) =>
		fetchPostMetrics(ctx, cred, externalPostIds),

	fetchAccountMetrics: (ctx, cred, _channel) => fetchAccountMetrics(ctx, cred),
} satisfies ProviderAdapter<typeof YoutubeSecret>;
