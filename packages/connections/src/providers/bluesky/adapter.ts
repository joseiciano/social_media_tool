import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
} from "./authorize";
import { isLoopback } from "./client-metadata";
import { deletePost } from "./delete";
import { fetchAccountMetrics, fetchPostMetrics } from "./metrics";
import { BLUESKY_POST_OPTION_FIELDS, BlueskyPostOptions } from "./options";
import { publish } from "./publish";
import { refresh } from "./refresh";
import { revoke } from "./revoke";
import { BLUESKY_VIDEO_RULES } from "./rules";
import { BlueskySecret } from "./secret";

export const blueskyAdapter = {
	id: "bluesky",
	displayName: "Bluesky",
	platforms: ["bluesky"],
	secretSchema: BlueskySecret,
	isConfigured: (env) =>
		Boolean(env.BLUESKY_CLIENT_PRIVATE_JWK) || isLoopback(env.BETTER_AUTH_URL),
	capabilities: {
		metrics: true,
		deletePost: true,
		revoke: true,
		refresh: true,
	},
	connectInput: { label: "Bluesky handle", placeholder: "you.bsky.social" },

	/** The library makes its own `state` and uses the redirect URI of the client metadata, so `input.state` and `input.redirectUri` are not used. */
	beginAuthorization: (ctx, input) => beginAuthorization(ctx, input),
	completeAuthorization: (ctx, input) => completeAuthorization(ctx, input),
	listAccounts: (ctx, cred, platform) => listAccounts(ctx, cred, platform),

	refresh: (ctx, cred) => refresh(ctx, cred),
	revoke: (ctx, cred) => revoke(ctx, cred),

	videoRules: (_platform: PlatformId) => BLUESKY_VIDEO_RULES,

	async describePostOptions(_ctx, _channel, _cred) {
		return BLUESKY_POST_OPTION_FIELDS;
	},

	postOptionsSchema: (_platform: PlatformId) => BlueskyPostOptions,

	publish: (ctx, input, cred) => publish(ctx, input, cred),

	deletePost: (ctx, cred, _channel, externalPostId) =>
		deletePost(ctx, cred, externalPostId),

	fetchPostMetrics: (ctx, cred, _channel, externalPostIds) =>
		fetchPostMetrics(ctx, cred, externalPostIds),

	fetchAccountMetrics: (ctx, cred, _channel) => fetchAccountMetrics(ctx, cred),
} satisfies ProviderAdapter<typeof BlueskySecret>;
