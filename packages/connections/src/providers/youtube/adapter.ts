import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import { PermanentError } from "../../errors";
import { YOUTUBE_POST_OPTION_FIELDS, YoutubePostOptions } from "./options";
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
		revoke: false,
		refresh: false,
	},

	async beginAuthorization(_ctx, _input) {
		throw notReady();
	},

	async completeAuthorization(_ctx, _input) {
		throw notReady();
	},

	async listAccounts(_ctx, _cred, _platform) {
		throw notReady();
	},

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
