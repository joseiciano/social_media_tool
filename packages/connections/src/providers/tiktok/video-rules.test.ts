import { describe, expect, it } from "vitest";
import { tiktokAdapter } from "./adapter";
import { TIKTOK_CAPTION_MAX_LENGTH, TIKTOK_VIDEO_RULES } from "./video-rules";

describe("videoRules('tiktok')", () => {
	it("is the adapter's rules, with the lists in the probe's names", () => {
		const rules = tiktokAdapter.videoRules("tiktok");
		expect(rules).toBe(TIKTOK_VIDEO_RULES);
		expect(rules.containers).toEqual(["mp4", "mov", "webm"]);
		expect(rules.codecs).toEqual(["h264", "h265", "vp8", "vp9"]);
		expect(rules.aspectRatios).toEqual([]);
	});

	it.each([
		["min duration", "minDurationSeconds", 3],
		["max duration", "maxDurationSeconds", 600],
		["max file size", "maxFileSizeBytes", 4_000_000_000],
		["caption length", "captionMaxLength", 2200],
	] as const)("%s sits at the boundary value", (_name, key, value) => {
		expect(TIKTOK_VIDEO_RULES[key]).toBe(value);
	});

	it("allows 360 to 4096 pixels on each side", () => {
		expect(TIKTOK_VIDEO_RULES.sizeRange).toEqual({
			minWidth: 360,
			maxWidth: 4096,
			minHeight: 360,
			maxHeight: 4096,
		});
	});

	it("keeps the caption limit and the caption count in step", () => {
		expect(TIKTOK_CAPTION_MAX_LENGTH).toBe(2200);
		expect(tiktokAdapter.countCaption("tiktok", "a".repeat(2200))).toBe(
			TIKTOK_VIDEO_RULES.captionMaxLength,
		);
	});
});
