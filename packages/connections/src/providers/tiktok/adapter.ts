import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import { countCaption } from "./count-caption";
import { fetchAccountMetrics, fetchPostMetrics } from "./metrics";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
	refresh,
	revoke,
} from "./oauth";
import { describePostOptions } from "./post-options";
import { TikTokPostOptions } from "./post-options-schema";
import { publish } from "./publish";
import { TikTokSecret } from "./secret";
import { TIKTOK_VIDEO_RULES } from "./video-rules";

export const tiktokAdapter = {
	id: "tiktok",
	displayName: "TikTok",
	platforms: ["tiktok"],
	secretSchema: TikTokSecret,
	isConfigured: (env) =>
		Boolean(env.TIKTOK_CLIENT_KEY) && Boolean(env.TIKTOK_CLIENT_SECRET),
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

	countCaption: (_platform: PlatformId, text: string) => countCaption(text),

	videoRules: (_platform: PlatformId) => TIKTOK_VIDEO_RULES,

	describePostOptions: (ctx, channel, cred) =>
		describePostOptions(ctx, channel, cred),

	postOptionsSchema: (_platform: PlatformId) => TikTokPostOptions,

	publish: (ctx, input, cred) => publish(ctx, input, cred),

	fetchPostMetrics: (ctx, cred, _channel, externalPostIds) =>
		fetchPostMetrics(ctx, cred, externalPostIds),

	fetchAccountMetrics: (ctx, cred, _channel) => fetchAccountMetrics(ctx, cred),
} satisfies ProviderAdapter<typeof TikTokSecret>;
