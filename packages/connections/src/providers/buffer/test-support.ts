import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import type { createTestUsers } from "@app/testing";
import { z } from "zod";
import "../../registry";
import type { ProviderAdapter } from "../../contract/adapter";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
	VideoSource,
} from "../../contract/types";
import { createKeyRing } from "../../crypto/key-ring";
import { createChannel } from "../../stores/channel-store";
import { upsertCredential } from "../../stores/credential-store";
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

export type PublishTarget = {
	workspaceId: string;
	cred: Cred<BufferSecret>;
	channel: ChannelRef;
};

/**
 * A real workspace row set for a publish: a stored Buffer credential and a channel of the given platform, so the
 * `buffer_post` foreign keys hold. Call it inside `users.inRequest`.
 */
export async function seedPublishTarget(
	users: ReturnType<typeof createTestUsers>,
	platform: ChannelRef["platform"] = "x",
): Promise<PublishTarget> {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const user = await users.create("buffer-publish");
	const profileId = z
		.string()
		.parse(
			(
				await getDb().query("SELECT id FROM profile WHERE workspace_id = $1", [
					user.workspaceId,
				])
			).rows[0]?.id,
		);
	const secret = bufferSecret({ organizationId: "org-1" });
	const stored = await upsertCredential({
		keyRing,
		workspaceId: user.workspaceId,
		provider: "buffer",
		credential: {
			externalAccountId: FAKE_BUFFER_ACCOUNT_ID,
			secret,
			accessExpiresAt: new Date(Date.now() + 3_600_000),
			refreshExpiresAt: null,
			scopes: ["posts:write"],
		},
	});
	const channel = await createChannel(user.workspaceId, {
		profileId,
		platform,
		externalAccountId: `acct-${crypto.randomUUID()}`,
		handle: "@firstaccount",
		displayName: "First Account",
		publishVia: "buffer",
		credentialId: stored.id,
		vendorChannelId: "buffer-channel-1",
	});
	return {
		workspaceId: user.workspaceId,
		cred: bufferCred({
			credentialId: stored.id,
			workspaceId: user.workspaceId,
			secret,
		}),
		channel,
	};
}

export type StepRecord = { name: string; replayed: boolean };

/**
 * A `PublishCtx` that records sleeps and logs and keeps each step result as JSON, like the job runner: a step whose
 * name already has a saved result is not run again (a replay). `saved` can be passed to a second run to replay it.
 */
export function recordingCtx(
	fetchImpl: typeof fetch,
	options: {
		saved?: Map<string, string>;
		freshCredential?: PublishCtx["freshCredential"];
	} = {},
) {
	const saved = options.saved ?? new Map<string, string>();
	const sleeps: Array<{ name: string; seconds: number }> = [];
	const steps: StepRecord[] = [];
	const logs: Array<{ event: string; fields: unknown }> = [];
	const ctx = bufferCtx({
		fetch: fetchImpl,
		log: (event: string, fields?: Record<string, unknown>) => {
			logs.push({ event, fields });
		},
		step: async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
			const hit = saved.get(name);
			if (hit !== undefined) {
				steps.push({ name, replayed: true });
				return JSON.parse(hit) as T;
			}
			steps.push({ name, replayed: false });
			const value = await fn();
			saved.set(name, JSON.stringify(value));
			return value;
		},
		sleep: async (name, seconds) => {
			sleeps.push({ name, seconds });
		},
		...(options.freshCredential
			? { freshCredential: options.freshCredential }
			: {}),
	});
	return { ctx, saved, sleeps, steps, logs };
}
