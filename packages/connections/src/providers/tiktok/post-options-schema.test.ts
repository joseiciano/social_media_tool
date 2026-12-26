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

describe("commercial content rules", () => {
	const NEEDS_CHOICE =
		"You need to indicate if your content promotes yourself, a third party, or both.";
	const NOT_PRIVATE = "Branded content cannot be private.";

	function issues(value: unknown) {
		const result = schema.safeParse(value);
		return result.success
			? []
			: result.error.issues.map((issue) => ({
					path: issue.path,
					message: issue.message,
				}));
	}

	it("rejects commercial content with neither choice, on commercialContent", () => {
		expect(
			issues({ privacy: "PUBLIC_TO_EVERYONE", commercialContent: true }),
		).toEqual([{ path: ["commercialContent"], message: NEEDS_CHOICE }]);
	});

	it("rejects branded content with Only me, on privacy", () => {
		expect(
			issues({
				privacy: "SELF_ONLY",
				commercialContent: true,
				brandedContent: true,
			}),
		).toEqual([{ path: ["privacy"], message: NOT_PRIVATE }]);
	});

	it("never gives both errors at once: branded content on already answers the first rule", () => {
		expect(
			issues({
				privacy: "SELF_ONLY",
				commercialContent: true,
				ownBrand: false,
				brandedContent: false,
			}),
		).toEqual([{ path: ["commercialContent"], message: NEEDS_CHOICE }]);
		expect(issues({ privacy: "SELF_ONLY", brandedContent: true })).toEqual([
			{ path: ["privacy"], message: NOT_PRIVATE },
		]);
	});

	it.each([
		{ privacy: "SELF_ONLY", commercialContent: true, ownBrand: true },
		{
			privacy: "PUBLIC_TO_EVERYONE",
			commercialContent: true,
			brandedContent: true,
		},
		{
			privacy: "FOLLOWER_OF_CREATOR",
			commercialContent: true,
			ownBrand: true,
			brandedContent: true,
		},
		{ privacy: "SELF_ONLY", ownBrand: true },
	])("accepts %j", (value) => {
		expect(issues(value)).toEqual([]);
	});
});
