import { describe, expect, it } from "vitest";
import {
	type AdapterKitOptions,
	adapterKitCases,
	failingFetch,
} from "../../../testing";
import { getAdapter, listProviders } from "../../registry";
import { blueskyAdapter } from "./adapter";
import { createFakePds } from "./fake-pds";
import { ALT_TEXT_MAX_LENGTH, BlueskyPostOptions } from "./options";
import { BLUESKY_VIDEO_RULES } from "./rules";
import { BlueskySecret } from "./secret";
import {
	blueskyChannel,
	blueskyCred,
	blueskyCtx,
	blueskyEnv,
	blueskyPublishInput,
	blueskySecret,
} from "./test-support";

const options: AdapterKitOptions<typeof blueskyAdapter.secretSchema> = {
	vendor: (scenario) =>
		blueskyCtx({
			fetch:
				scenario.kind === "ok"
					? createFakePds().fetch
					: failingFetch(scenario.kind),
		}),
	cred: blueskyCred(),
	channel: blueskyChannel,
	publishInput: blueskyPublishInput(),
	// The kit's create cases want UnknownOutcome for a lost answer; every publish step is safe to repeat, so publish.test.ts has a per-step error table instead.
	skipErrorMapping: ["publish"],
};

describe("adapter kit: bluesky", () => {
	for (const kitCase of adapterKitCases(blueskyAdapter, options)) {
		it(kitCase.name, kitCase.run);
	}
});

describe("capabilities", () => {
	it("can delete a post, and has no metrics yet", () => {
		expect(blueskyAdapter.capabilities).toMatchObject({
			deletePost: true,
			metrics: false,
		});
	});
});

describe("videoRules", () => {
	it("is mp4 of any codec, 1 to 180 seconds, 300 MB, no aspect or size rule, caption 300", () => {
		expect(blueskyAdapter.videoRules("bluesky")).toEqual({
			containers: ["mp4"],
			codecs: [],
			minDurationSeconds: 1,
			maxDurationSeconds: 180,
			maxFileSizeBytes: 300_000_000,
			aspectRatios: [],
			sizeRange: null,
			captionMaxLength: 300,
		});
		expect(BLUESKY_VIDEO_RULES.captionMaxLength).toBe(300);
	});
});

describe("post options", () => {
	it("accepts no options and short alt text", () => {
		expect(BlueskyPostOptions.safeParse({}).success).toBe(true);
		expect(BlueskyPostOptions.safeParse({ altText: "x" }).success).toBe(true);
		expect(
			BlueskyPostOptions.safeParse({ altText: "x".repeat(ALT_TEXT_MAX_LENGTH) })
				.success,
		).toBe(true);
	});

	it("rejects 1,001 characters with the error on altText", () => {
		const result = blueskyAdapter
			.postOptionsSchema("bluesky")
			.safeParse({ altText: "x".repeat(ALT_TEXT_MAX_LENGTH + 1) });
		expect(result.success).toBe(false);
		expect(result.error?.issues.map((issue) => issue.path)).toEqual([
			["altText"],
		]);
	});

	it("describes one optional text field altText without a vendor call", async () => {
		const ctx = blueskyCtx();
		const fields = await blueskyAdapter.describePostOptions(
			ctx,
			blueskyChannel,
			blueskyCred(),
		);
		expect(fields).toHaveLength(1);
		expect(fields[0]).toMatchObject({ type: "text", id: "altText" });
		expect(fields[0]?.required).toBeFalsy();
	});
});

describe("secretSchema", () => {
	it("rejects a session with no access token or a bad server url", () => {
		const secret = blueskySecret();
		expect(
			BlueskySecret.safeParse({
				...secret,
				tokenSet: { ...secret.tokenSet, access_token: undefined },
			}).success,
		).toBe(false);
		expect(
			BlueskySecret.safeParse({ ...secret, serverUrl: "not a url" }).success,
		).toBe(false);
	});
});

describe("registry", () => {
	it("lists Bluesky with its connect input", () => {
		const listing = listProviders(blueskyEnv).find(
			(entry) => entry.id === "bluesky",
		);
		expect(listing).toMatchObject({
			displayName: "Bluesky",
			platforms: ["bluesky"],
			revokes: true,
			refreshes: true,
			connectInput: { label: "Bluesky handle", placeholder: "you.bsky.social" },
		});
		expect(getAdapter("bluesky", blueskyEnv).id).toBe("bluesky");
	});

	it("is configured with the key, or on a loopback address, and not otherwise", () => {
		const bare = {
			...blueskyEnv,
			BLUESKY_CLIENT_PRIVATE_JWK: "",
			BETTER_AUTH_URL: "https://app.example",
		} as Env;
		expect(blueskyAdapter.isConfigured(bare)).toBe(false);
		expect(
			blueskyAdapter.isConfigured({
				...bare,
				BLUESKY_CLIENT_PRIVATE_JWK: "{}",
			}),
		).toBe(true);
		expect(
			blueskyAdapter.isConfigured({
				...bare,
				BETTER_AUTH_URL: "http://localhost:5173",
			}),
		).toBe(true);
	});
});
