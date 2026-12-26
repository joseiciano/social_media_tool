import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { CheckedVideo, ProblemCode } from "./check-video";
import { checkVideoForPlatform } from "./rules-for";

const FITS: CheckedVideo = {
	container: "mp4",
	videoCodec: "h264",
	durationSeconds: 30,
	sizeBytes: 10_000_000,
	width: 1080,
	height: 1920,
};

function codes(video: Partial<CheckedVideo>): ProblemCode[] | undefined {
	return checkVideoForPlatform(
		env,
		{ ...FITS, ...video },
		"tiktok",
	)?.problems.map((problem) => problem.code);
}

describe("TikTok video rules at each boundary", () => {
	it("accepts a video that fits", () => {
		expect(codes({})).toEqual([]);
	});

	it.each([
		["2.9 s", { durationSeconds: 2.9 }, ["too_short"]],
		["3 s", { durationSeconds: 3 }, []],
		["600 s", { durationSeconds: 600 }, []],
		["601 s", { durationSeconds: 601 }, ["too_long"]],
		["4,000,000,000 bytes", { sizeBytes: 4_000_000_000 }, []],
		["4,000,000,001 bytes", { sizeBytes: 4_000_000_001 }, ["too_large"]],
		["width 359", { width: 359 }, ["size_range"]],
		["width 360", { width: 360 }, []],
		["width 4096", { width: 4096 }, []],
		["width 4097", { width: 4097 }, ["size_range"]],
		["height 359", { height: 359 }, ["size_range"]],
		["height 360", { height: 360 }, []],
		["height 4096", { height: 4096 }, []],
		["height 4097", { height: 4097 }, ["size_range"]],
		["any aspect ratio", { width: 4096, height: 360 }, []],
	] as [string, Partial<CheckedVideo>, ProblemCode[]][])(
		"%s",
		(_name, video, expected) => {
			expect(codes(video)).toEqual(expected);
		},
	);

	it.each(["mp4", "mov", "webm"])("accepts the %s container", (container) => {
		expect(codes({ container })).toEqual([]);
	});

	it.each(["avi", "mkv", null])("rejects the %s container", (container) => {
		expect(codes({ container })).toEqual(["container"]);
	});

	it.each(["h264", "h265", "vp8", "vp9"])(
		"accepts the %s codec",
		(videoCodec) => {
			expect(codes({ videoCodec })).toEqual([]);
		},
	);

	it.each(["av1", "mpeg4", null])("rejects the %s codec", (videoCodec) => {
		expect(codes({ videoCodec })).toEqual(["codec"]);
	});
});
