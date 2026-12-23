import type { ProviderAdapter } from "../../contract/adapter";
import type { PlatformId, VideoRules } from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	beginAuthorization,
	completeAuthorization,
	listAccounts,
	refresh,
	selectOrganization,
} from "./oauth";
import { planLimits } from "./plan-limits";
import { bufferPostOptionsSchema, postOptionFields } from "./post-options";
import { BufferSecret } from "./secret";
import { countBufferCaption, joinVideoRules } from "./video-rules";

/** The platforms Buffer can post to for this tool. A platform is offered only when a direct adapter lists it. */
export const BUFFER_PLATFORMS: readonly PlatformId[] = [
	"x",
	"linkedin",
	"tiktok",
	"bluesky",
	"youtube",
];

export const NOT_AVAILABLE_YET = "Posting through Buffer is not available yet.";

export type BufferAdapterDeps = {
	/** Every direct provider adapter. Read when `videoRules` runs, so an adapter added later to the same array counts. */
	directAdapters: readonly ProviderAdapter[];
};

/**
 * Builds the real Buffer adapter. The registry passes its list of direct adapters so Buffer can read each
 * platform's static data (video rules); this folder imports no other provider.
 */
export function createBufferAdapter({ directAdapters }: BufferAdapterDeps) {
	const directOf = (platform: PlatformId) =>
		directAdapters.find((adapter) => adapter.platforms.includes(platform));

	return {
		id: "buffer",
		displayName: "Buffer",
		/** Read on each use, so a module that loads late (an import cycle through the registry) still counts. */
		get platforms(): PlatformId[] {
			return BUFFER_PLATFORMS.filter((platform) => directOf(platform));
		},
		secretSchema: BufferSecret,
		isConfigured: (env) =>
			Boolean(env.BUFFER_CLIENT_ID) && Boolean(env.BUFFER_CLIENT_SECRET),
		capabilities: {
			metrics: false,
			deletePost: false,
			revoke: false,
			refresh: true,
		},

		beginAuthorization: (ctx, input) => beginAuthorization(ctx, input),

		completeAuthorization: (ctx, input) => completeAuthorization(ctx, input),

		listAccounts: (ctx, cred, platform) => listAccounts(ctx, cred, platform),

		selectOrganization: (ctx, cred, organizationId) =>
			selectOrganization(ctx, cred, organizationId),

		planLimits: (ctx, cred) => planLimits(ctx, cred),

		refresh: (ctx, cred) => refresh(ctx, cred),

		/** The stricter of Buffer's limits and the platform adapter's own. */
		videoRules(platform: PlatformId): VideoRules {
			const direct = directOf(platform);
			if (!direct) {
				throw new PermanentError({
					message: `No direct adapter lists the platform ${platform}.`,
					userMessage: "This platform is not available through Buffer.",
				});
			}
			return joinVideoRules(direct.videoRules(platform));
		},

		countCaption: (platform: PlatformId, text: string) =>
			countBufferCaption(directOf(platform), platform, text),

		describePostOptions: async (_ctx, channel, _cred) =>
			postOptionFields(channel.platform),

		postOptionsSchema: (platform: PlatformId) =>
			bufferPostOptionsSchema(platform),

		publish: async (_ctx, _input, _cred) => {
			throw new PermanentError({
				message: NOT_AVAILABLE_YET,
				userMessage: NOT_AVAILABLE_YET,
			});
		},
	} satisfies ProviderAdapter<typeof BufferSecret>;
}

export type BufferAdapter = ReturnType<typeof createBufferAdapter>;
