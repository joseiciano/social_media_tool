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

/** The byte at `index` of a `streamedVideoSource`. */
export function patternByte(index: number): number {
	return index % 251;
}

/** The sum of the first `size` pattern bytes: what a fake upload server should have received. */
export function patternChecksum(size: number): number {
	let sum = 0;
	for (let index = 0; index < size; index++) sum += patternByte(index);
	return sum;
}

export type StreamedVideo = VideoSource & {
	/** Every `read` range asked for, in order. */
	reads: { offset: number; length: number }[];
};

/**
 * A video of `sizeBytes` that never exists in memory: `read` streams the pattern bytes of the asked
 * range in 64 KiB chunks. Use it for sizes where holding the file would hide a bug.
 */
export function streamedVideoSource(
	sizeBytes: number,
	overrides: Partial<VideoSource> = {},
): StreamedVideo {
	const reads: { offset: number; length: number }[] = [];
	const video = fakeVideoSource(new Uint8Array(0), {
		sizeBytes,
		read: async (range) => {
			const offset = range?.offset ?? 0;
			const length = range?.length ?? sizeBytes - offset;
			reads.push({ offset, length });
			const end = Math.min(offset + length, sizeBytes);
			let at = offset;
			return new ReadableStream<Uint8Array>({
				pull(controller) {
					const next = Math.min(64 * 1024, end - at);
					if (next <= 0) {
						controller.close();
						return;
					}
					const chunk = new Uint8Array(next);
					for (let index = 0; index < next; index++) {
						chunk[index] = patternByte(at + index);
					}
					at += next;
					controller.enqueue(chunk);
				},
			});
		},
		...overrides,
	});
	return Object.assign(video, { reads });
}
