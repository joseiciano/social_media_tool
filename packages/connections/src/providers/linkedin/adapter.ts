import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import { PermanentError } from "../../errors";
import { LINKEDIN_POST_OPTION_FIELDS, LinkedinPostOptions } from "./options";
import { LINKEDIN_VIDEO_RULES } from "./rules";
import { LinkedinSecret } from "./secret";

function notReady(): PermanentError {
	return new PermanentError({
		message: "LinkedIn is not ready yet.",
		userMessage: "LinkedIn is not ready yet.",
	});
}

export const linkedinAdapter = {
	id: "linkedin",
	displayName: "LinkedIn",
	platforms: ["linkedin"],
	secretSchema: LinkedinSecret,
	isConfigured: (env) =>
		Boolean(env.LINKEDIN_CLIENT_ID) && Boolean(env.LINKEDIN_CLIENT_SECRET),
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

	videoRules: (_platform: PlatformId) => LINKEDIN_VIDEO_RULES,

	async describePostOptions(_ctx, _channel, _cred) {
		return LINKEDIN_POST_OPTION_FIELDS;
	},

	postOptionsSchema: (_platform: PlatformId) => LinkedinPostOptions,

	async publish(_ctx, _input, _cred) {
		throw notReady();
	},
} satisfies ProviderAdapter<typeof LinkedinSecret>;
