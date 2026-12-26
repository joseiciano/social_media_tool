import { afterEach, describe, expect, it, vi } from "vitest";
import { LINKEDIN_VERSION, restHeaders, versionAgeMonths } from "./version";

const MAX_AGE_MONTHS = 10;

function ageNow(): number {
	return versionAgeMonths(LINKEDIN_VERSION, new Date());
}

afterEach(() => {
	vi.useRealTimers();
});

describe("LINKEDIN_VERSION", () => {
	it("is six digits, YYYYMM with a real month", () => {
		expect(LINKEDIN_VERSION).toMatch(/^\d{4}(0[1-9]|1[0-2])$/);
	});

	it(`is not more than ${MAX_AGE_MONTHS} months older than today; move the constant and re-check LinkedIn's sunset list when this fails`, () => {
		expect(ageNow()).toBeLessThanOrEqual(MAX_AGE_MONTHS);
	});

	it("is too old when the clock is set 11 months later, and still fresh at 10", () => {
		const [year, month] = [
			Number(LINKEDIN_VERSION.slice(0, 4)),
			Number(LINKEDIN_VERSION.slice(4, 6)),
		];
		vi.useFakeTimers();
		vi.setSystemTime(new Date(Date.UTC(year, month - 1 + 10, 15)));
		expect(ageNow()).toBe(10);
		expect(ageNow()).not.toBeGreaterThan(MAX_AGE_MONTHS);
		vi.setSystemTime(new Date(Date.UTC(year, month - 1 + 11, 15)));
		expect(ageNow()).toBe(11);
		expect(ageNow()).toBeGreaterThan(MAX_AGE_MONTHS);
	});
});

describe("versionAgeMonths", () => {
	it("counts calendar months across a year change", () => {
		expect(versionAgeMonths("202611", new Date(Date.UTC(2026, 10, 30)))).toBe(
			0,
		);
		expect(versionAgeMonths("202611", new Date(Date.UTC(2027, 0, 1)))).toBe(2);
		expect(versionAgeMonths("202611", new Date(Date.UTC(2027, 9, 1)))).toBe(11);
	});
});

describe("restHeaders", () => {
	it("sends the token, the version and the Rest.li protocol version", () => {
		expect(restHeaders("tok")).toEqual({
			Authorization: "Bearer tok",
			"LinkedIn-Version": LINKEDIN_VERSION,
			"X-Restli-Protocol-Version": "2.0.0",
		});
		expect(LINKEDIN_VERSION).toBe("202611");
	});
});
