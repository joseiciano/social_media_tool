import { env } from "cloudflare:workers";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
	VideoSource,
} from "../../contract/types";
import type { YoutubeSecret } from "./secret";

export const youtubeEnv: Env = { ...env };

export const YOUTUBE_CHANNEL_ID = "UC-fake-channel-0001";

export function youtubeCtx(overrides: Partial<PublishCtx> = {}): PublishCtx {
	return {
		env: youtubeEnv,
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

export function youtubeSecret(): YoutubeSecret {
	return {
		accessToken: "fake-access-token",
		refreshToken: "fake-refresh-token",
		channelId: YOUTUBE_CHANNEL_ID,
	};
}

export function youtubeCred(
	overrides: Partial<Cred<YoutubeSecret>> = {},
): Cred<YoutubeSecret> {
	return {
		credentialId: `cred-${crypto.randomUUID()}`,
		workspaceId: "workspace-1",
		externalAccountId: YOUTUBE_CHANNEL_ID,
		secret: youtubeSecret(),
		accessExpiresAt: new Date(Date.now() + 3_600_000),
		refreshExpiresAt: null,
		scopes: [
			"https://www.googleapis.com/auth/youtube.upload",
			"https://www.googleapis.com/auth/youtube.readonly",
		],
		...overrides,
	};
}

export const youtubeChannel: ChannelRef = {
	id: "channel-1",
	workspaceId: "workspace-1",
	profileId: null,
	platform: "youtube",
	handle: "@fakechannel",
	displayName: "Fake Channel",
	publishVia: "api",
	vendorChannelId: YOUTUBE_CHANNEL_ID,
	provider: "youtube",
	status: "active",
};

/** A small in-memory video: `read` returns the bytes (or the asked range). */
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

export const VALID_YOUTUBE_OPTIONS = {
	title: "My video",
	privacy: "unlisted",
	madeForKids: "no",
	notifySubscribers: true,
};

export function youtubePublishInput(
	key: string = crypto.randomUUID(),
	overrides: Partial<PublishInput> = {},
): PublishInput {
	return {
		channel: youtubeChannel,
		video: fakeVideoSource(),
		caption: "hello",
		options: VALID_YOUTUBE_OPTIONS,
		idempotencyKey: key,
		...overrides,
	};
}
