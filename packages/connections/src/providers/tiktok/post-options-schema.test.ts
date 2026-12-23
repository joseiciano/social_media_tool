import { describe, expect, it } from "vitest";
import { tiktokAdapter } from "./adapter";

const schema = tiktokAdapter.postOptionsSchema("tiktok");

describe("postOptionsSchema", () => {
	it("needs privacy and defaults every switch to false", () => {
		expect(schema.parse({ privacy: "SELF_ONLY" })).toEqual({
			privacy: "SELF_ONLY",
			allowComments: false,
			allowDuet: false,
			allowStitch: false,
			commercialContent: false,
			ownBrand: false,
			brandedContent: false,
		});
	});

	it.each([
		{},
		undefined,
		null,
		{ privacy: "EVERYONE" },
		{ privacy: "" },
		{ privacy: "SELF_ONLY", allowDuet: "yes" },
	])("rejects %j", (value) => {
		expect(schema.safeParse(value).success).toBe(false);
	});

	it.each([
		"PUBLIC_TO_EVERYONE",
		"MUTUAL_FOLLOW_FRIENDS",
		"FOLLOWER_OF_CREATOR",
		"SELF_ONLY",
	])("accepts %s", (privacy) => {
		expect(schema.safeParse({ privacy }).success).toBe(true);
	});
});
