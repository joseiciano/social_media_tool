import { describe, expect, it } from "vitest";
import { adapterKitCases, failingFetch } from "../../../testing";
import { BUFFER_PLATFORMS, NOT_AVAILABLE_YET } from "./create-buffer-adapter";
import { createFakeBuffer } from "./fake-buffer-http";
import { BufferSecret } from "./secret";
import {
	bufferChannel,
	bufferCred,
	bufferCtx,
	bufferEnv,
	bufferPublishInput,
	bufferSecret,
	testBufferAdapter,
	testDirectAdapters,
} from "./test-support";
import { joinVideoRules } from "./video-rules";

const secret = bufferSecret();

const options = {
	vendor: (scenario: { kind: string }) =>
		bufferCtx({
			fetch:
				scenario.kind === "ok"
					? createFakeBuffer({
							knownAccessTokens: [secret.accessToken],
							knownRefreshTokens: [secret.refreshToken],
						}).fetch
					: failingFetch(scenario.kind as Parameters<typeof failingFetch>[0]),
		}),
	// No organization is chosen yet, so listAccounts reads the organizations from Buffer.
	cred: bufferCred({ secret }),
	channel: bufferChannel,
	publishInput: bufferPublishInput(),
	// publish is interim until ticket 04; its steps get a per-step error table then (a network error is a create only in "create").
	skipErrorMapping: ["publish"],
} satisfies Parameters<typeof adapterKitCases<typeof BufferSecret>>[1];

describe("adapter kit: buffer", () => {
	for (const kitCase of adapterKitCases(testBufferAdapter, options)) {
		// Ticket 04 removes this filter with the interim publish.
		if (kitCase.name === "publish returns an externalPostId") continue;
		it(kitCase.name, kitCase.run);
	}
});

describe("adapter kit: buffer, post options for each platform", () => {
	for (const platform of testBufferAdapter.platforms) {
		const perPlatform = {
			...options,
			channel: { ...bufferChannel, platform },
		} satisfies Parameters<typeof adapterKitCases<typeof BufferSecret>>[1];
		for (const kitCase of adapterKitCases(testBufferAdapter, perPlatform)) {
			if (kitCase.name !== "postOptionsSchema agrees with describePostOptions")
				continue;
			it(`${platform}: ${kitCase.name}`, kitCase.run);
		}
	}
});

describe("adapter kit: buffer with a chosen organization", () => {
	const chosen = {
		...options,
		vendor: (scenario: { kind: string }) =>
			bufferCtx({
				fetch:
					scenario.kind === "ok"
						? createFakeBuffer({
								knownAccessTokens: [secret.accessToken],
								knownRefreshTokens: [secret.refreshToken],
							}).fetch
						: failingFetch(scenario.kind as Parameters<typeof failingFetch>[0]),
			}),
		cred: bufferCred({ secret: { ...secret, organizationId: "org-1" } }),
	} satisfies Parameters<typeof adapterKitCases<typeof BufferSecret>>[1];
	for (const kitCase of adapterKitCases(testBufferAdapter, chosen)) {
		if (kitCase.name === "publish returns an externalPostId") continue;
		it(kitCase.name, kitCase.run);
	}
});

describe("shell", () => {
	it("cannot revoke, has no metrics or post delete, and refreshes", () => {
		expect(testBufferAdapter.capabilities).toEqual({
			metrics: false,
			deletePost: false,
			revoke: false,
			refresh: true,
		});
		expect("revoke" in testBufferAdapter).toBe(false);
	});

	it("is configured only when both secrets are set", () => {
		const on = { BUFFER_CLIENT_ID: "id", BUFFER_CLIENT_SECRET: "s" } as Env;
		expect(testBufferAdapter.isConfigured(on)).toBe(true);
		expect(
			testBufferAdapter.isConfigured({ ...on, BUFFER_CLIENT_SECRET: "" }),
		).toBe(false);
		expect(
			testBufferAdapter.isConfigured({
				...on,
				BUFFER_CLIENT_ID: undefined,
			} as unknown as Env),
		).toBe(false);
		expect(testBufferAdapter.isConfigured({} as Env)).toBe(false);
		expect(testBufferAdapter.isConfigured(bufferEnv)).toBe(true);
	});

	it("offers the Buffer platforms that have a direct adapter", () => {
		expect(testBufferAdapter.platforms).toEqual([
			"x",
			"tiktok",
			"bluesky",
			"youtube",
		]);
		expect(BUFFER_PLATFORMS).toContain("linkedin");
	});

	it("has no platform when no direct adapter is given", async () => {
		const { createBufferAdapter } = await import("./create-buffer-adapter");
		const empty = createBufferAdapter({ directAdapters: [] });
		expect(empty.platforms).toEqual([]);
		expect(() => empty.videoRules("x")).toThrow();
	});

	it("gives the joined video rules for each platform with an adapter", () => {
		for (const direct of testDirectAdapters) {
			for (const platform of direct.platforms) {
				expect(testBufferAdapter.videoRules(platform)).toEqual(
					joinVideoRules(direct.videoRules(platform)),
				);
			}
		}
		expect(() => testBufferAdapter.videoRules("linkedin")).toThrow();
	});

	it("does not publish yet", async () => {
		await expect(
			testBufferAdapter.publish(
				bufferCtx(),
				bufferPublishInput(),
				bufferCred(),
			),
		).rejects.toMatchObject({
			name: "PermanentError",
			userMessage: NOT_AVAILABLE_YET,
		});
	});

	it("needs an access token and a refresh token in the secret", () => {
		expect(BufferSecret.safeParse(bufferSecret()).success).toBe(true);
		expect(
			BufferSecret.safeParse({ ...bufferSecret(), organizationId: "o" })
				.success,
		).toBe(true);
		for (const key of ["accessToken", "refreshToken"]) {
			expect(
				BufferSecret.safeParse({ ...bufferSecret(), [key]: "" }).success,
			).toBe(false);
		}
		expect(BufferSecret.safeParse({ accessToken: "a" }).success).toBe(false);
	});
});
