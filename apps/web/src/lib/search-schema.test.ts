import { describe, expect, it } from "vitest";
import { ProfileSearch, profileSearch } from "./search-schema";

const ID = "6f1c1b0e-3b1a-4c53-9c59-0d6f6a3f5a11";

describe("ProfileSearch", () => {
	it("leaves a missing value missing, keeps all and a profile id", () => {
		expect(ProfileSearch.parse({}).profile).toBeUndefined();
		expect(ProfileSearch.parse({ profile: "all" }).profile).toBe("all");
		expect(ProfileSearch.parse({ profile: ID }).profile).toBe(ID);
	});

	it("drops anything else", () => {
		for (const profile of ["nope", "", 5, null, ["x"], `${ID}x`]) {
			expect(ProfileSearch.parse({ profile }).profile).toBeUndefined();
		}
	});
});

describe("profileSearch", () => {
	it("clears the parameter for all", () => {
		expect(profileSearch("all")).toEqual({ profile: undefined });
		expect(profileSearch(ID)).toEqual({ profile: ID });
	});
});
