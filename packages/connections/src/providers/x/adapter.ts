import { z } from "zod";
import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId } from "../../contract/types";
import { countCaption } from "./count-caption";
import { deletePost } from "./delete-post";
import { fetchAccountMetrics, fetchPostMetrics } from "./metrics";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
	refresh,
	revoke,
} from "./oauth";
import { publish } from "./publish";
import { XSecret } from "./secret";
import { X_VIDEO_RULES } from "./video-rules";

const NoOptions = z.object({}).strict().optional();

export const xAdapter = {
	id: "x",
	displayName: "X",
	platforms: ["x"],
	secretSchema: XSecret,
	isConfigured: (env) =>
		Boolean(env.X_CLIENT_ID) && Boolean(env.X_CLIENT_SECRET),
	capabilities: {
		metrics: true,
		deletePost: true,
		revoke: true,
		refresh: true,
	},

	beginAuthorization: (ctx, input) => beginAuthorization(ctx, input),

	completeAuthorization: (ctx, input) => completeAuthorization(ctx, input),

	listAccounts: (ctx, cred, platform) => listAccounts(ctx, cred, platform),

	refresh: (ctx, cred) => refresh(ctx, cred),

	revoke: (ctx, cred) => revoke(ctx, cred),

	countCaption: (_platform: PlatformId, text: string) => countCaption(text),

	videoRules: (_platform: PlatformId) => X_VIDEO_RULES,

	describePostOptions: async (_ctx, _channel, _cred) => [],

	postOptionsSchema: (_platform: PlatformId) => NoOptions,

	publish: (ctx, input, cred) => publish(ctx, input, cred),

	deletePost: (ctx, cred, _channel, externalPostId) =>
		deletePost(ctx, cred, externalPostId),

	fetchPostMetrics: (ctx, cred, _channel, externalPostIds) =>
		fetchPostMetrics(ctx, cred, externalPostIds),

	fetchAccountMetrics: (ctx, cred, _channel) => fetchAccountMetrics(ctx, cred),
} satisfies ProviderAdapter<typeof XSecret>;
