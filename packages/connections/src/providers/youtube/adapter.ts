import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
} from "./authorize";
import { YOUTUBE_POST_OPTION_FIELDS, YoutubePostOptions } from "./options";
import { refresh } from "./refresh";
import { revoke } from "./revoke";
import { countYoutubeCaption, YOUTUBE_VIDEO_RULES } from "./rules";
import { YoutubeSecret } from "./secret";

function notReady(): PermanentError {
	return new PermanentError({
		message: "YouTube is not ready yet.",
		userMessage: "YouTube is not ready yet.",
	});
}

export const youtubeAdapter = {
	id: "youtube",
	displayName: "YouTube",
	platforms: ["youtube"],
	secretSchema: YoutubeSecret,
	isConfigured: (env) =>
		Boolean(env.YOUTUBE_CLIENT_ID) && Boolean(env.YOUTUBE_CLIENT_SECRET),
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

	videoRules: (_platform: PlatformId) => YOUTUBE_VIDEO_RULES,

	countCaption: (_platform: PlatformId, text: string) =>
		countYoutubeCaption(text),

	async describePostOptions(_ctx, _channel, _cred) {
		return YOUTUBE_POST_OPTION_FIELDS;
	},

	postOptionsSchema: (_platform: PlatformId) => YoutubePostOptions,

	async publish(_ctx, _input, _cred) {
		throw notReady();
	},
} satisfies ProviderAdapter<typeof YoutubeSecret>;
