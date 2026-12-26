import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
} from "./authorize";
import { deletePost } from "./delete";
import { LINKEDIN_POST_OPTION_FIELDS, LinkedinPostOptions } from "./options";
import { publish } from "./publish";
import { LINKEDIN_VIDEO_RULES } from "./rules";
import { LinkedinSecret } from "./secret";

export const linkedinAdapter = {
	id: "linkedin",
	displayName: "LinkedIn",
	platforms: ["linkedin"],
	secretSchema: LinkedinSecret,
	isConfigured: (env) =>
		Boolean(env.LINKEDIN_CLIENT_ID) && Boolean(env.LINKEDIN_CLIENT_SECRET),
	capabilities: {
		metrics: false,
		deletePost: true,
		revoke: false,
		refresh: false,
	},

	beginAuthorization,
	completeAuthorization,
	listAccounts,

	videoRules: (_platform: PlatformId) => LINKEDIN_VIDEO_RULES,

	async describePostOptions(_ctx, _channel, _cred) {
		return LINKEDIN_POST_OPTION_FIELDS;
	},

	postOptionsSchema: (_platform: PlatformId) => LinkedinPostOptions,

	publish,
	deletePost,
} satisfies ProviderAdapter<typeof LinkedinSecret>;
