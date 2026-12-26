import { describe, expect, it } from "vitest";
import {
	InsightsSearch,
	ProfileSearch,
	profileSearch,
	QueueSearch,
} from "./search-schema";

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

describe("QueueSearch", () => {
	it("keeps a known status, a post id and a step of 14 days", () => {
		expect(
			QueueSearch.parse({ status: "failed", post: ID, since: 28 }),
		).toEqual({
			status: "failed",
			post: ID,
			since: 28,
		});
		expect(QueueSearch.parse({ since: 364 }).since).toBe(364);
	});

	it("drops an unknown status, so the page shows All", () => {
		for (const status of ["publishing", "cancelled", "", 3, null]) {
			expect(QueueSearch.parse({ status }).status).toBeUndefined();
		}
	});

	it("drops a since that is not a step of 14 up to 365, and a post that is not an id", () => {
		for (const since of [0, 7, 15, 378, 400, -14, "14", 14.5]) {
			expect(QueueSearch.parse({ since }).since).toBeUndefined();
		}
		expect(QueueSearch.parse({ post: "nope" }).post).toBeUndefined();
	});
});

describe("compose and scheduled", () => {
	it("keeps compose only as true", () => {
		expect(ProfileSearch.parse({ compose: true }).compose).toBe(true);
		for (const compose of [false, "true", 1, null, "x"]) {
			expect(ProfileSearch.parse({ compose }).compose).toBeUndefined();
		}
	});

	it("keeps scheduled as a count from 1 to 20 and drops the rest", () => {
		expect(QueueSearch.parse({ scheduled: 2 }).scheduled).toBe(2);
		for (const scheduled of [0, 21, 1.5, "2", -1, null]) {
			expect(QueueSearch.parse({ scheduled }).scheduled).toBeUndefined();
		}
	});
});

describe("InsightsSearch", () => {
	it("keeps a range of 7, 30 or 90 and drops anything else", () => {
		for (const range of [7, 30, 90]) {
			expect(InsightsSearch.parse({ range }).range).toBe(range);
		}
		for (const range of [0, 14, "30", null, 30.5]) {
			expect(InsightsSearch.parse({ range }).range).toBeUndefined();
		}
		expect(InsightsSearch.parse({}).range).toBeUndefined();
	});

	it("parses together with the profile", () => {
		const both = InsightsSearch.extend(ProfileSearch.shape).parse({
			profile: ID,
			range: 7,
		});
		expect(both).toMatchObject({ profile: ID, range: 7 });
	});
});
