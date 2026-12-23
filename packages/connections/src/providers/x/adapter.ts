import { z } from "zod";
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

	videoRules: (_platform: PlatformId) => X_VIDEO_RULES,

	describePostOptions: async (_ctx, _channel, _cred) => [],

	postOptionsSchema: (_platform: PlatformId) => NoOptions,

	async publish(_ctx, _input, _cred) {
		throw new PermanentError({
			message: "X posting is not available yet.",
			userMessage: "X posting is not available yet.",
		});
	},
} satisfies ProviderAdapter<typeof XSecret>;
