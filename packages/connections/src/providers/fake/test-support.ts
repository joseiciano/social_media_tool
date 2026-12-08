import { env } from "cloudflare:workers";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
} from "../../contract/types";
import { type FakeFaultResult, setFakeFaults } from "./faults";
import type { FakeSecret } from "./tokens";

export const devEnv: Env = { ...env, DEV_ROUTES: "1" };

export function fakeCtx(overrides: Partial<PublishCtx> = {}): PublishCtx {
	return {
		env: devEnv,
		fetch: (() => {
			throw new Error("The Fake adapter makes no network call.");
		}) as unknown as typeof fetch,
		log: () => undefined,
		now: () => new Date(),
		step: (_name, fn) => fn(),
		sleep: async () => undefined,
		...overrides,
	};
}

export function fakeCred(
	overrides: Partial<Cred<FakeSecret>> = {},
): Cred<FakeSecret> {
	return {
		credentialId: `cred-${crypto.randomUUID()}`,
		workspaceId: "workspace-1",
		externalAccountId: "ada",
		secret: {
			accessToken: "fake-at-1",
			refreshToken: `fake-rt-${crypto.randomUUID()}`,
			handle: "ada",
			accountCount: 2,
		},
		accessExpiresAt: new Date(Date.now() + 3_600_000),
		refreshExpiresAt: null,
		scopes: ["fake.read"],
		...overrides,
	};
}

export const fakeChannel: ChannelRef = {
	id: "channel-1",
	workspaceId: "workspace-1",
	profileId: null,
	platform: "fake",
	handle: "@ada",
	displayName: "Fake ada",
	publishVia: "api",
	vendorChannelId: "fake-channel-ada",
	provider: "fake",
	status: "active",
};

export function fakePublishInput(
	key: string = crypto.randomUUID(),
): PublishInput {
	return {
		channel: fakeChannel,
		video: {
			sizeBytes: 1,
			contentType: "video/mp4",
			durationSeconds: 10,
			width: 1080,
			height: 1920,
			read: async () => new ReadableStream(),
			publicUrl: async () => "https://media.invalid/v.mp4",
		},
		caption: "hello",
		options: { visibility: "public" },
		idempotencyKey: key,
	};
}

export async function setFault(
	call: "refresh" | "publish" | "revoke" | "metrics",
	result: FakeFaultResult,
) {
	await setFakeFaults(devEnv, { [call]: result });
}
