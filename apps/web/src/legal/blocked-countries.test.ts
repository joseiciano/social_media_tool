import { describe, expect, it } from "vitest";
import { BLOCKED_SIGN_UP_COUNTRIES } from "./blocked-countries";

const EU = [
	"AT",
	"BE",
	"BG",
	"HR",
	"CY",
	"CZ",
	"DK",
	"EE",
	"FI",
	"FR",
	"DE",
	"GR",
	"HU",
	"IE",
	"IT",
	"LV",
	"LT",
	"LU",
	"MT",
	"NL",
	"PL",
	"PT",
	"RO",
	"SK",
	"SI",
	"ES",
	"SE",
];

describe("BLOCKED_SIGN_UP_COUNTRIES", () => {
	it("holds the 27 EU states, IS, LI, NO and GB and nothing else", () => {
		expect([...BLOCKED_SIGN_UP_COUNTRIES].sort()).toEqual(
			[...EU, "IS", "LI", "NO", "GB"].sort(),
		);
		expect(BLOCKED_SIGN_UP_COUNTRIES).toHaveLength(31);
	});
});
