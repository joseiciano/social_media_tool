import { env } from "cloudflare:workers";
import "../../registry";
import type { ProviderAdapter } from "../../contract/adapter";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
	VideoSource,
} from "../../contract/types";
import { blueskyAdapter } from "../bluesky/adapter";
import { tiktokAdapter } from "../tiktok/adapter";
import { xAdapter } from "../x/adapter";
import { youtubeAdapter } from "../youtube/adapter";
import { createBufferAdapter } from "./create-buffer-adapter";
import {
	FAKE_BUFFER_ACCOUNT_ID,
	FAKE_BUFFER_CLIENT_ID,
	FAKE_BUFFER_CLIENT_SECRET,
} from "./fake-buffer-http";
import type { BufferSecret } from "./secret";

/** The direct adapters the tests give the Buffer adapter: X, TikTok, Bluesky and YouTube (no LinkedIn). */
export const testDirectAdapters: ProviderAdapter[] = [
	xAdapter,
	tiktokAdapter,
	blueskyAdapter,
	youtubeAdapter,
];

export const testBufferAdapter = createBufferAdapter({
	directAdapters: testDirectAdapters,
});

/** A Worker env with the fake Buffer app set and no `DEV_ROUTES`: the real Buffer adapter is the one the registry lists. */
export const bufferEnv: Env = {
	...env,
	DEV_ROUTES: undefined,
	BUFFER_CLIENT_ID: FAKE_BUFFER_CLIENT_ID,
	BUFFER_CLIENT_SECRET: FAKE_BUFFER_CLIENT_SECRET,
} as unknown as Env;

export function bufferCtx(overrides: Partial<PublishCtx> = {}): PublishCtx {
	return {
		env: bufferEnv,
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

export function bufferSecret(
	overrides: Partial<BufferSecret> = {},
): BufferSecret {
	return {
		accessToken: "fake-access-0",
		refreshToken: "fake-refresh-0",
		...overrides,
	};
}

export function bufferCred(
	overrides: Partial<Cred<BufferSecret>> = {},
): Cred<BufferSecret> {
	return {
		credentialId: `cred-${crypto.randomUUID()}`,
		workspaceId: "workspace-1",
		externalAccountId: FAKE_BUFFER_ACCOUNT_ID,
		secret: bufferSecret(),
		accessExpiresAt: new Date(Date.now() + 3_600_000),
		refreshExpiresAt: null,
		scopes: ["account:read", "posts:read", "posts:write", "offline_access"],
		...overrides,
	};
}

export const bufferChannel: ChannelRef = {
	id: "channel-1",
	workspaceId: "workspace-1",
	profileId: null,
	platform: "x",
	handle: "@firstaccount",
	displayName: "First Account",
	publishVia: "buffer",
	vendorChannelId: "buffer-channel-1",
	provider: "buffer",
	status: "active",
};

/** The test URL `publicUrl()` returns. */
export const TEST_PUBLIC_URL = "https://media.invalid/v.mp4";

/** A small in-memory video. `publicUrl()` returns `TEST_PUBLIC_URL`. */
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
		publicUrl: async () => TEST_PUBLIC_URL,
		...overrides,
	};
}

export function bufferPublishInput(
	key: string = crypto.randomUUID(),
	overrides: Partial<PublishInput> = {},
): PublishInput {
	return {
		channel: bufferChannel,
		video: fakeVideoSource(),
		caption: "hello",
		options: {},
		idempotencyKey: key,
		...overrides,
	};
}
