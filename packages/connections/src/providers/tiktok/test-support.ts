import { env } from "cloudflare:workers";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
	VideoSource,
} from "../../contract/types";
import type { TikTokSecret } from "./secret";

export const tiktokEnv: Env = { ...env };

export const TIKTOK_OPEN_ID = "open-id-0001";

export function tiktokCtx(overrides: Partial<PublishCtx> = {}): PublishCtx {
	return {
		env: tiktokEnv,
		fetch: (() => {
			throw new Error("This test makes no network call.");
		}) as unknown as typeof fetch,
		log: () => undefined,
		now: () => new Date(),
		step: (_name, fn) => fn(),
		sleep: async () => undefined,
		...overrides,
	};
}

export function tiktokSecret(): TikTokSecret {
	return {
		accessToken: "fake-access-token-0",
		refreshToken: "fake-refresh-token-0",
		openId: TIKTOK_OPEN_ID,
		username: "firstcreator",
		displayName: "First Creator",
	};
}

export function tiktokCred(
	overrides: Partial<Cred<TikTokSecret>> = {},
): Cred<TikTokSecret> {
	return {
		credentialId: `cred-${crypto.randomUUID()}`,
		workspaceId: "workspace-1",
		externalAccountId: TIKTOK_OPEN_ID,
		secret: tiktokSecret(),
		accessExpiresAt: new Date(Date.now() + 7_200_000),
		refreshExpiresAt: new Date(Date.now() + 180 * 86_400_000),
		scopes: [
			"user.info.basic",
			"user.info.stats",
			"video.publish",
			"video.list",
		],
		...overrides,
	};
}

export const tiktokChannel: ChannelRef = {
	id: "channel-1",
	workspaceId: "workspace-1",
	profileId: null,
	platform: "tiktok",
	handle: "@firstcreator",
	displayName: "First Creator",
	publishVia: "api",
	vendorChannelId: TIKTOK_OPEN_ID,
	provider: "tiktok",
	status: "active",
};

/** A small in-memory video: `read` returns the bytes, or the asked range. */
export function fakeVideoSource(
	bytes: Uint8Array = new Uint8Array([1, 2, 3, 4]),
	overrides: Partial<VideoSource> = {},
): VideoSource {
	return {
		sizeBytes: bytes.byteLength,
		contentType: "video/mp4",
		durationSeconds: 10,
		width: 1080,
		height: 1920,
		read: async (range) => {
			const part = range
				? bytes.slice(range.offset, range.offset + range.length)
				: bytes;
			return new ReadableStream({
				start(controller) {
					controller.enqueue(part);
					controller.close();
				},
			});
		},
		publicUrl: async () => "https://media.invalid/v.mp4",
		...overrides,
	};
}

export function tiktokPublishInput(
	key: string = crypto.randomUUID(),
	overrides: Partial<PublishInput> = {},
): PublishInput {
	return {
		channel: tiktokChannel,
		video: fakeVideoSource(),
		caption: "hello",
		options: {},
		idempotencyKey: key,
		...overrides,
	};
}
