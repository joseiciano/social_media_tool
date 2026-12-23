import { describe, expect, it } from "vitest";
import { adapterKitCases, failingFetch } from "../../../testing";
import { xAdapter } from "./adapter";
import { createFakeX, FAKE_X_ACCOUNT_1 } from "./fake-x";
import { XSecret } from "./secret";
import { xChannel, xCred, xCtx, xPublishInput, xSecret } from "./test-support";
import { X_VIDEO_RULES } from "./video-rules";

const options = {
	vendor: (scenario: { kind: string }) =>
		xCtx({
			fetch:
				scenario.kind === "ok"
					? createFakeX({
							otherTokens: FAKE_X_ACCOUNT_1,
							refreshTokens: { [xSecret().refreshToken]: FAKE_X_ACCOUNT_1 },
						}).fetch
					: failingFetch(scenario.kind as Parameters<typeof failingFetch>[0]),
		}),
	cred: xCred(),
	channel: xChannel,
	publishInput: xPublishInput(),
	// listAccounts reads the saved secret and calls nothing, so it has no failure to map. Ticket 04 builds publish.
	skipErrorMapping: ["publish", "listAccounts"],
} satisfies Parameters<typeof adapterKitCases<typeof XSecret>>[1];

// Ticket 04 removes this name filter and the "publish" skip above, with the interim publish.
describe("adapter kit: x", () => {
	const cases = adapterKitCases(xAdapter, options).filter(
		(kitCase) => kitCase.name !== "publish returns an externalPostId",
	);
	for (const kitCase of cases) it(kitCase.name, kitCase.run);
});

describe("shell", () => {
	it("has the capabilities of ticket 01 and no metrics methods", () => {
		expect(xAdapter.capabilities).toEqual({
			metrics: false,
			deletePost: false,
			revoke: true,
			refresh: true,
		});
		expect(xAdapter.platforms).toEqual(["x"]);
		expect("fetchPostMetrics" in xAdapter).toBe(false);
		expect("deletePost" in xAdapter).toBe(false);
	});

	it("is configured only when both secrets are set", () => {
		const on = { X_CLIENT_ID: "id", X_CLIENT_SECRET: "secret" } as Env;
		expect(xAdapter.isConfigured(on)).toBe(true);
		expect(xAdapter.isConfigured({ ...on, X_CLIENT_SECRET: "" })).toBe(false);
		expect(
			xAdapter.isConfigured({
				...on,
				X_CLIENT_ID: undefined,
			} as unknown as Env),
		).toBe(false);
		expect(xAdapter.isConfigured({} as Env)).toBe(false);
	});

	it("gives the final video rules", () => {
		expect(xAdapter.videoRules("x")).toEqual({
			containers: ["mp4"],
			codecs: ["h264"],
			minDurationSeconds: 0.5,
			maxDurationSeconds: 1200,
			maxFileSizeBytes: 512_000_000,
			aspectRatios: [],
			sizeRange: null,
			captionMaxLength: 280,
		});
		expect(X_VIDEO_RULES.captionMaxLength).toBe(280);
	});

	it("counts a caption the way X does, against the 280 limit", () => {
		const limit = xAdapter.videoRules("x").captionMaxLength;
		expect(xAdapter.countCaption("x", "a".repeat(280))).toBe(280);
		expect(xAdapter.countCaption("x", "a".repeat(281))).toBe(281);
		expect(xAdapter.countCaption("x", "a".repeat(281))).toBeGreaterThan(limit);
		expect(xAdapter.countCaption("x", "漢".repeat(141))).toBeGreaterThan(limit);
	});

	it("has no post options and accepts only undefined or an empty object", async () => {
		expect(
			await xAdapter.describePostOptions(xCtx(), xChannel, xCred()),
		).toEqual([]);
		const schema = xAdapter.postOptionsSchema("x");
		expect(schema.safeParse(undefined).success).toBe(true);
		expect(schema.safeParse({}).success).toBe(true);
		expect(schema.safeParse({ title: "a" }).success).toBe(false);
		expect(schema.safeParse(null).success).toBe(false);
		expect(schema.safeParse("a").success).toBe(false);
	});

	it("lists the one account from the saved secret with no call", async () => {
		const accounts = await xAdapter.listAccounts(xCtx(), xCred(), "x");
		expect(accounts).toEqual([
			{
				platform: "x",
				externalAccountId: xCred().externalAccountId,
				vendorChannelId: xCred().externalAccountId,
				handle: "@firstaccount",
				displayName: "First Account",
			},
		]);
	});

	it("says posting is not available yet", async () => {
		await expect(
			xAdapter.publish(xCtx(), xPublishInput(), xCred()),
		).rejects.toMatchObject({ userMessage: "X posting is not available yet." });
	});

	it("needs all four secret fields", () => {
		expect(XSecret.safeParse(xSecret()).success).toBe(true);
		for (const key of Object.keys(xSecret())) {
			expect(XSecret.safeParse({ ...xSecret(), [key]: "" }).success).toBe(
				false,
			);
		}
	});
});
