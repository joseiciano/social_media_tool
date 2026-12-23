import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import { PermanentError } from "../../errors";
import { countCaption } from "./count-caption";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
	refresh,
	revoke,
} from "./oauth";
import { describePostOptions } from "./post-options";
import { TikTokPostOptions } from "./post-options-schema";
import { TikTokSecret } from "./secret";
import { TIKTOK_VIDEO_RULES } from "./video-rules";

const NOT_AVAILABLE = "TikTok posting is not available yet.";

export const tiktokAdapter = {
	id: "tiktok",
	displayName: "TikTok",
	platforms: ["tiktok"],
	secretSchema: TikTokSecret,
	isConfigured: (env) =>
		Boolean(env.TIKTOK_CLIENT_KEY) && Boolean(env.TIKTOK_CLIENT_SECRET),
	capabilities: {
		metrics: false,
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

	publish: async (_ctx, _input, _cred) => {
		throw new PermanentError({
			message: NOT_AVAILABLE,
			userMessage: NOT_AVAILABLE,
		});
	},
} satisfies ProviderAdapter<typeof TikTokSecret>;
