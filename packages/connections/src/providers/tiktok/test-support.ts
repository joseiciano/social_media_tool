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
		options: { privacy: "SELF_ONLY" },
		idempotencyKey: key,
		...overrides,
	};
}

export type RecordedPublish = {
	ctx: PublishCtx;
	/** Names of the steps that ran (not the ones replayed from `saved`). */
	ran: string[];
	sleeps: Array<{ name: string; seconds: number }>;
	logs: Array<{ event: string; fields: unknown }>;
	/** Step results as JSON text, by step name. Pass it to `recordingCtx` again to replay. */
	saved: Map<string, string>;
};

/**
 * A `PublishCtx` whose `step` saves each result by name as JSON (so a replay finds it and a result that is not plain
 * data is caught) and whose `sleep` records the wait instead of waiting.
 */
export function recordingCtx(
	overrides: Partial<PublishCtx> = {},
	saved: Map<string, string> = new Map(),
): RecordedPublish {
	const ran: string[] = [];
	const sleeps: RecordedPublish["sleeps"] = [];
	const logs: RecordedPublish["logs"] = [];
	const ctx = tiktokCtx({
		step: async <T>(name: string, fn: () => Promise<T>) => {
			const kept = saved.get(name);
			if (kept !== undefined) return JSON.parse(kept) as T;
			ran.push(name);
			const result = await fn();
			saved.set(name, JSON.stringify(result));
			return JSON.parse(JSON.stringify(result)) as T;
		},
		sleep: async (name, seconds) => {
			sleeps.push({ name, seconds });
		},
		log: (event, fields) => {
			logs.push({ event, fields });
		},
		...overrides,
	});
	return { ctx, ran, sleeps, logs, saved };
}

/** `size` bytes that differ from place to place, so a wrong slice shows. */
export function patternBytes(size: number): Uint8Array {
	const block = 4096;
	const base = new Uint8Array(block);
	for (let i = 0; i < block; i++) base[i] = (i * 31 + 7) & 255;
	const bytes = new Uint8Array(size);
	for (let at = 0; at < size; at += block) {
		bytes.set(base.subarray(0, Math.min(block, size - at)), at);
		bytes[at] = (at / block) & 255;
		if (at + 1 < size) bytes[at + 1] = ((at / block) >> 8) & 255;
	}
	return bytes;
}

/** True when both arrays hold the same bytes (a fast check for large arrays). */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
	return true;
}
