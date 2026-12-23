import { describe, expect, it } from "vitest";
import { tiktokAdapter } from "./adapter";
import { countCaption } from "./count-caption";

describe("countCaption", () => {
	it.each([
		["2200 ASCII", "a".repeat(2200), 2200],
		["2201 ASCII", "a".repeat(2201), 2201],
		["empty", "", 0],
		["one emoji", "👾", 2],
		["accented letter in NFC", "é", 1],
		["ZWJ family counts every unit", "👨‍👩‍👧‍👦", 11],
		["flag", "🇫🇷", 4],
		["CJK", "漢字", 2],
	])("%s", (_name, text, expected) => {
		expect(countCaption(text)).toBe(expected);
	});

	it("does not normalize: a decomposed accent counts two units", () => {
		expect(countCaption("é")).toBe(2);
	});

	it("is the adapter's count for the tiktok platform", () => {
		expect(tiktokAdapter.countCaption("tiktok", "a👾")).toBe(3);
	});
});
