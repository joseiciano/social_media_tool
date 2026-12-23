import { describe, expect, it } from "vitest";
import { countCaption } from "./count-caption";

describe("countCaption", () => {
	it.each([
		["280 ASCII", "a".repeat(280), 280],
		["281 ASCII", "a".repeat(281), 281],
		["140 CJK", "漢".repeat(140), 280],
		["hiragana", "あ", 2],
		["empty", "", 0],
		["curly quotes and dashes", "“a”—b", 5],
		["accented Latin", "é", 1],
		["Hello, world! wave", "Hello, world! 👋", 16],
		["emoji", "👾", 2],
		["copyright and registered signs", "©®", 2],
		["copyright with emoji presentation", "©\uFE0F", 2],
		["skin tone", "🙋🏽", 2],
		["ZWJ sequence", "👨‍🎤", 2],
		["family", "👨‍👩‍👧‍👦", 2],
		["flag", "🇫🇷", 2],
		["keycap", "1️⃣", 2],
		["two emoji", "👾👾", 4],
		["café NFC", "café", 4],
		["café NFD", "café", 4],
	])("%s", (_name, text, expected) => {
		expect(countCaption(text)).toBe(expected);
	});

	it.each([
		["short URL", "https://example.com", 23],
		["long path", "https://example.com/very/long/path", 23],
		["100 character URL", `https://example.com/${"a".repeat(80)}`, 23],
		["http scheme", "http://example.com", 23],
		[
			"two URLs, 10 letters and 3 spaces",
			"abcde https://a.com/x https://b.com/y fghij",
			59,
		],
		["two URLs and 8 letters", "abcdefgh https://a.com/x https://b.com/y", 56],
		["trailing period", "see https://example.com.", 4 + 23 + 1],
		["trailing mixed punctuation", "https://example.com/a?!),", 27],
		["bare domain is text", "example.com", 11],
		["scheme with nothing after", "https://", 8],
		["URL inside a word is text", "xhttps://a.com", 14],
		["URL after an open bracket", "(https://a.com/x)", 1 + 23 + 1],
		["URL then emoji", "https://a.com 👾", 23 + 1 + 2],
	])("%s", (_name, text, expected) => {
		expect(countCaption(text)).toBe(expected);
	});
});
