import { describe, expect, it } from "vitest";
import {
	EXPIRY_WARNING_MS,
	expiresWithinWarning,
	signInExpiresAt,
} from "./sign-in-expiry";

const at = (ms: number) => new Date(1_800_000_000_000 + ms);
const DAY = 24 * 60 * 60 * 1000;

describe("signInExpiresAt", () => {
	it("ends with the refresh token for a provider that refreshes", () => {
		expect(
			signInExpiresAt({
				accessExpiresAt: at(DAY),
				refreshExpiresAt: at(60 * DAY),
				canRefresh: true,
			}),
		).toEqual(at(60 * DAY));
	});

	it("does not end for a provider that refreshes with a refresh token that never ends", () => {
		expect(
			signInExpiresAt({
				accessExpiresAt: at(DAY),
				refreshExpiresAt: null,
				canRefresh: true,
			}),
		).toBeNull();
	});

	it("ends with the access token for a provider that cannot refresh", () => {
		expect(
			signInExpiresAt({
				accessExpiresAt: at(60 * DAY),
				refreshExpiresAt: null,
				canRefresh: false,
			}),
		).toEqual(at(60 * DAY));
	});
});

describe("expiresWithinWarning", () => {
	it("is true up to exactly 7 days ahead and for a past time", () => {
		expect(expiresWithinWarning(at(EXPIRY_WARNING_MS), at(0))).toBe(true);
		expect(expiresWithinWarning(at(-DAY), at(0))).toBe(true);
	});

	it("is false beyond 7 days and for no end", () => {
		expect(expiresWithinWarning(at(EXPIRY_WARNING_MS + 1), at(0))).toBe(false);
		expect(expiresWithinWarning(null, at(0))).toBe(false);
	});
});
