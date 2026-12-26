import { env } from "cloudflare:workers";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
	VideoSource,
} from "../../contract/types";
import { FAKE_ADA } from "./fake-pds";
import type { BlueskySecret } from "./secret";

export const blueskyEnv: Env = { ...env };

export function blueskyCtx(overrides: Partial<PublishCtx> = {}): PublishCtx {
	return {
		env: blueskyEnv,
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

export const BLUESKY_DID = FAKE_ADA.did;

export function blueskySecret(): BlueskySecret {
	return {
		did: BLUESKY_DID,
		serverUrl: "https://pds.example.test",
		dpopJwk: {
			kty: "EC",
			crv: "P-256",
			x: "Q-azCPnCXk6zp2aTIuKBdwMrUwx_-TuPaTYb2oyFiUw",
			y: "sclTbWTjhBnBd9YcCJIlMJF1BSZAvwTYYKeX9NJKruc",
			d: "T6GntbwuS9fjLqhIRVJKdkm01ouZi1sMxEFm8rDbMYQ",
			kid: "dpop-key-1",
		},
		authMethod: { method: "none" },
		tokenSet: {
			iss: "https://bsky.social",
			sub: BLUESKY_DID,
			aud: "https://pds.example.test",
			scope: "atproto transition:generic",
			refresh_token: "refresh-token-value",
			access_token: "access-token-value",
			token_type: "DPoP",
			expires_at: "2030-01-01T00:00:00.000Z",
		},
	};
}

export function blueskyCred(
	overrides: Partial<Cred<BlueskySecret>> = {},
): Cred<BlueskySecret> {
	return {
		credentialId: `cred-${crypto.randomUUID()}`,
		workspaceId: "workspace-1",
		externalAccountId: BLUESKY_DID,
		secret: blueskySecret(),
		accessExpiresAt: new Date(Date.now() + 3_600_000),
		refreshExpiresAt: null,
		scopes: ["atproto", "transition:generic"],
		...overrides,
	};
}

export const blueskyChannel: ChannelRef = {
	id: "channel-1",
	workspaceId: "workspace-1",
	profileId: null,
	platform: "bluesky",
	handle: "@ada.bsky.social",
	displayName: "Ada",
	publishVia: "api",
	vendorChannelId: BLUESKY_DID,
	provider: "bluesky",
	status: "active",
};

/** A small in-memory video: `read` returns the bytes, `publicUrl` is never used by Bluesky. */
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

export function blueskyPublishInput(
	key: string = crypto.randomUUID(),
	overrides: Partial<PublishInput> = {},
): PublishInput {
	return {
		channel: blueskyChannel,
		video: fakeVideoSource(),
		caption: "hello",
		options: {},
		idempotencyKey: key,
		...overrides,
	};
}

/** A video of `sizeBytes` zero bytes that is produced chunk by chunk, so no test holds it whole. */
export function streamedVideoSource(
	sizeBytes: number,
	chunkBytes = 64 * 1024,
): VideoSource {
	return fakeVideoSource(new Uint8Array(0), {
		sizeBytes,
		read: async () => {
			let sent = 0;
			return new ReadableStream<Uint8Array>({
				pull(controller) {
					const next = Math.min(chunkBytes, sizeBytes - sent);
					if (next <= 0) {
						controller.close();
						return;
					}
					sent += next;
					controller.enqueue(new Uint8Array(next));
				},
			});
		},
	});
}
