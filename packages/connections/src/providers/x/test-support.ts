import { env } from "cloudflare:workers";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
	VideoSource,
} from "../../contract/types";
import type { XSecret } from "./secret";

export const xEnv: Env = { ...env };

export const X_USER_ID = "1000000000000000001";

export function xCtx(overrides: Partial<PublishCtx> = {}): PublishCtx {
	return {
		env: xEnv,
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

export function xSecret(): XSecret {
	return {
		accessToken: "fake-access-token-0",
		refreshToken: "fake-refresh-token-0",
		username: "firstaccount",
		name: "First Account",
	};
}

export function xCred(overrides: Partial<Cred<XSecret>> = {}): Cred<XSecret> {
	return {
		credentialId: `cred-${crypto.randomUUID()}`,
		workspaceId: "workspace-1",
		externalAccountId: X_USER_ID,
		secret: xSecret(),
		accessExpiresAt: new Date(Date.now() + 7_200_000),
		refreshExpiresAt: null,
		scopes: [
			"tweet.read",
			"tweet.write",
			"users.read",
			"media.write",
			"offline.access",
		],
		...overrides,
	};
}

export const xChannel: ChannelRef = {
	id: "channel-1",
	workspaceId: "workspace-1",
	profileId: null,
	platform: "x",
	handle: "@firstaccount",
	displayName: "First Account",
	publishVia: "api",
	vendorChannelId: X_USER_ID,
	provider: "x",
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

export function xPublishInput(
	key: string = crypto.randomUUID(),
	overrides: Partial<PublishInput> = {},
): PublishInput {
	return {
		channel: xChannel,
		video: fakeVideoSource(),
		caption: "hello",
		options: {},
		idempotencyKey: key,
		...overrides,
	};
}
