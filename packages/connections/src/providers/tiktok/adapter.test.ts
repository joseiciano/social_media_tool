import { describe, expect, it } from "vitest";
import { adapterKitCases, failingFetch } from "../../../testing";
import { tiktokAdapter } from "./adapter";
import { createFakeTikTok, FAKE_TIKTOK_ACCOUNT_1 } from "./fake-tiktok";
import { TikTokSecret } from "./secret";
import {
	tiktokChannel,
	tiktokCred,
	tiktokCtx,
	tiktokPublishInput,
	tiktokSecret,
} from "./test-support";
import { TIKTOK_VIDEO_RULES } from "./video-rules";

const options = {
	vendor: (scenario: { kind: string }) =>
		tiktokCtx({
			fetch:
				scenario.kind === "ok"
					? createFakeTikTok({
							otherTokens: FAKE_TIKTOK_ACCOUNT_1,
							refreshTokens: {
								[tiktokSecret().refreshToken]: FAKE_TIKTOK_ACCOUNT_1,
							},
						}).fetch
					: failingFetch(scenario.kind as Parameters<typeof failingFetch>[0]),
		}),
	cred: tiktokCred(),
	channel: tiktokChannel,
	publishInput: tiktokPublishInput(),
	// listAccounts reads the saved secret and calls nothing, so it has no failure to map. publish maps errors per step (publish.test.ts): its early steps are reads, so the kit's "network error is UnknownOutcome" does not fit.
	skipErrorMapping: ["publish", "listAccounts"],
} satisfies Parameters<typeof adapterKitCases<typeof TikTokSecret>>[1];

describe("adapter kit: tiktok", () => {
	for (const kitCase of adapterKitCases(tiktokAdapter, options)) {
		it(kitCase.name, kitCase.run);
	}
});

describe("shell", () => {
	it("can revoke and refresh and has no metrics or delete yet", () => {
		expect(tiktokAdapter.capabilities).toEqual({
			metrics: false,
			deletePost: false,
			revoke: true,
			refresh: true,
		});
		expect(tiktokAdapter.platforms).toEqual(["tiktok"]);
	});

	it("is configured only when both secrets are set", () => {
		const on = {
			TIKTOK_CLIENT_KEY: "key",
			TIKTOK_CLIENT_SECRET: "secret",
		} as Env;
		expect(tiktokAdapter.isConfigured(on)).toBe(true);
		expect(
			tiktokAdapter.isConfigured({ ...on, TIKTOK_CLIENT_SECRET: "" }),
		).toBe(false);
		expect(
			tiktokAdapter.isConfigured({
				...on,
				TIKTOK_CLIENT_KEY: undefined,
			} as unknown as Env),
		).toBe(false);
		expect(tiktokAdapter.isConfigured({} as Env)).toBe(false);
	});

	it("gives the final video rules", () => {
		expect(tiktokAdapter.videoRules("tiktok")).toEqual({
			containers: ["mp4", "mov", "webm"],
			codecs: ["h264", "h265", "vp8", "vp9"],
			minDurationSeconds: 3,
			maxDurationSeconds: 600,
			maxFileSizeBytes: 4_000_000_000,
			aspectRatios: [],
			sizeRange: {
				minWidth: 360,
				maxWidth: 4096,
				minHeight: 360,
				maxHeight: 4096,
			},
			captionMaxLength: 2200,
		});
		expect(TIKTOK_VIDEO_RULES.captionMaxLength).toBe(2200);
	});

	it("lists the one account from the saved secret with no call", async () => {
		const accounts = await tiktokAdapter.listAccounts(
			tiktokCtx(),
			tiktokCred(),
			"tiktok",
		);
		expect(accounts).toEqual([
			{
				platform: "tiktok",
				externalAccountId: tiktokCred().externalAccountId,
				vendorChannelId: tiktokCred().externalAccountId,
				handle: "@firstcreator",
				displayName: "First Creator",
			},
		]);
	});

	it("needs all five secret fields", () => {
		expect(TikTokSecret.safeParse(tiktokSecret()).success).toBe(true);
		for (const key of Object.keys(tiktokSecret())) {
			expect(
				TikTokSecret.safeParse({ ...tiktokSecret(), [key]: "" }).success,
			).toBe(false);
		}
	});
});
