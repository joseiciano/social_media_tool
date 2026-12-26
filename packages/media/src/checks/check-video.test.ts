import type { PlatformId, VideoRules } from "@app/connections";
import { describe, expect, it } from "vitest";
import { type CheckedVideo, checkVideo } from "./check-video";
import { formatLimitDuration, formatLimitSize } from "./messages";

const ANY: Pick<VideoRules, "aspectRatios" | "sizeRange" | "captionMaxLength"> =
	{
		aspectRatios: [],
		sizeRange: null,
		captionMaxLength: 100,
	};

const MB = 1_000_000;

const RULES: Record<Exclude<PlatformId, "fake">, VideoRules> = {
	linkedin: {
		...ANY,
		containers: ["mp4"],
		codecs: [],
		minDurationSeconds: 3,
		maxDurationSeconds: 1800,
		maxFileSizeBytes: 500 * MB,
	},
	x: {
		...ANY,
		containers: ["MP4"],
		codecs: [],
		minDurationSeconds: 0.5,
		maxDurationSeconds: 1200,
		maxFileSizeBytes: 512 * MB,
	},
	tiktok: {
		...ANY,
		containers: ["mp4", "mov", "webm"],
		codecs: ["H.264", "H.265", "VP8", "VP9"],
		minDurationSeconds: 3,
		maxDurationSeconds: 600,
		maxFileSizeBytes: 4_000 * MB,
		sizeRange: {
			minWidth: 360,
			maxWidth: 4096,
			minHeight: 360,
			maxHeight: 4096,
		},
	},
	bluesky: {
		...ANY,
		containers: ["mp4"],
		codecs: [],
		minDurationSeconds: 0,
		maxDurationSeconds: 180,
		maxFileSizeBytes: 300_000_000,
	},
	youtube: {
		...ANY,
		containers: ["mp4", "mov", "webm"],
		codecs: [],
		minDurationSeconds: 1,
		maxDurationSeconds: 43_200,
		maxFileSizeBytes: 256_000 * MB,
	},
};

const FITS: CheckedVideo = {
	container: "mp4",
	videoCodec: "h264",
	durationSeconds: 30,
	sizeBytes: 10 * MB,
	width: 1080,
	height: 1920,
};

function codes(
	platform: PlatformId,
	rules: VideoRules,
	change: Partial<CheckedVideo>,
) {
	return checkVideo({ video: { ...FITS, ...change }, platform, rules })
		.problems;
}

describe("checkVideo against each platform's limits", () => {
	for (const [platform, rules] of Object.entries(RULES) as [
		Exclude<PlatformId, "fake">,
		VideoRules,
	][]) {
		it(`${platform}: a video that fits has no problems`, () => {
			expect(checkVideo({ video: FITS, platform, rules })).toEqual({
				ok: true,
				problems: [],
			});
		});

		it(`${platform}: duration and size pass at the limit and fail one step past it`, () => {
			expect(
				codes(platform, rules, { durationSeconds: rules.maxDurationSeconds }),
			).toEqual([]);
			expect(
				codes(platform, rules, {
					durationSeconds: rules.maxDurationSeconds + 0.1,
				}).map((p) => p.code),
			).toEqual(["too_long"]);
			expect(
				codes(platform, rules, { sizeBytes: rules.maxFileSizeBytes }),
			).toEqual([]);
			expect(
				codes(platform, rules, { sizeBytes: rules.maxFileSizeBytes + 1 }).map(
					(p) => p.code,
				),
			).toEqual(["too_large"]);
			if (rules.minDurationSeconds > 0) {
				expect(
					codes(platform, rules, { durationSeconds: rules.minDurationSeconds }),
				).toEqual([]);
				expect(
					codes(platform, rules, {
						durationSeconds: rules.minDurationSeconds - 0.1,
					}).map((p) => p.code),
				).toEqual(["too_short"]);
			}
		});
	}

	for (const [platform, rules] of Object.entries(RULES)) {
		it(`${platform}: every listed container and codec passes and an unlisted one fails`, () => {
			for (const container of rules.containers) {
				expect(
					codes(platform as PlatformId, rules, {
						container: container.toLowerCase(),
					}),
				).toEqual([]);
			}
			expect(
				codes(platform as PlatformId, rules, { container: "avi" }).map(
					(p) => p.code,
				),
			).toEqual(["container"]);
			for (const codec of rules.codecs) {
				expect(
					codes(platform as PlatformId, rules, {
						videoCodec: codec.replace(".", "").toLowerCase(),
					}),
				).toEqual([]);
			}
			if (rules.codecs.length > 0) {
				expect(
					codes(platform as PlatformId, rules, { videoCodec: "av1" }).map(
						(p) => p.code,
					),
				).toEqual(["codec"]);
			}
		});
	}

	it("tiktok: the pixel range passes at 360 and 4096 and fails one pixel outside", () => {
		const rules = RULES.tiktok;
		expect(codes("tiktok", rules, { width: 360, height: 4096 })).toEqual([]);
		expect(
			codes("tiktok", rules, { width: 359, height: 1920 }).map((p) => p.code),
		).toEqual(["size_range"]);
		expect(
			codes("tiktok", rules, { width: 1080, height: 4097 }).map((p) => p.code),
		).toEqual(["size_range"]);
	});

	it("x: a MOV file and an unknown codec list each name their rule", () => {
		expect(codes("x", RULES.x, { container: "mov" })).toEqual([
			{ code: "container", message: "X accepts MP4 only" },
		]);
		expect(codes("tiktok", RULES.tiktok, { videoCodec: "av1" })).toEqual([
			{
				code: "codec",
				message: "TikTok accepts H.264, H.265, VP8 or VP9 video only",
			},
		]);
	});
});

describe("rule names and the any-value lists", () => {
	const open: VideoRules = {
		...ANY,
		containers: [],
		codecs: [],
		minDurationSeconds: 0,
		maxDurationSeconds: 100,
		maxFileSizeBytes: 100 * MB,
	};

	it("empty container and codec lists accept anything", () => {
		expect(
			codes("fake", open, { container: "webm", videoCodec: "other" }),
		).toEqual([]);
	});

	it("names match after lower-casing and dropping every character that is not a letter or digit", () => {
		const rules = { ...open, containers: ["MP4"], codecs: ["H.264"] };
		expect(codes("fake", rules, {})).toEqual([]);
		expect(
			codes("fake", { ...rules, codecs: ["H.265"] }, {}).map((p) => p.code),
		).toEqual(["codec"]);
	});

	it("a non-empty list rejects a video with no container or codec", () => {
		const rules = { ...open, containers: ["mp4"], codecs: ["h264"] };
		expect(
			codes("fake", rules, { container: null, videoCodec: null }).map(
				(p) => p.code,
			),
		).toEqual(["container", "codec"]);
	});
});

describe("aspect ratio", () => {
	const rules: VideoRules = {
		...ANY,
		containers: [],
		codecs: [],
		minDurationSeconds: 0,
		maxDurationSeconds: 100,
		maxFileSizeBytes: 100 * MB,
		aspectRatios: ["9:16"],
	};

	it("accepts 1080x1920 and 1079x1920 and refuses 1:1 and 16:9", () => {
		expect(codes("fake", rules, { width: 1080, height: 1920 })).toEqual([]);
		expect(codes("fake", rules, { width: 1079, height: 1920 })).toEqual([]);
		expect(codes("fake", rules, { width: 1000, height: 1000 })).toEqual([
			{ code: "aspect_ratio", message: "Aspect ratio must be 9:16 for Fake" },
		]);
		expect(
			codes("fake", rules, { width: 1920, height: 1080 }).map((p) => p.code),
		).toEqual(["aspect_ratio"]);
	});

	it("accepts any of several ratios, and refuses a width just outside 1 percent", () => {
		const several = { ...rules, aspectRatios: ["9:16", "1:1"] };
		expect(codes("fake", several, { width: 500, height: 500 })).toEqual([]);
		expect(
			codes("fake", several, { width: 1000, height: 1100 }).map((p) => p.code),
		).toEqual(["aspect_ratio"]);
		expect(
			codes("fake", rules, { width: 1080, height: 1900 }).map((p) => p.code),
		).toEqual(["aspect_ratio"]);
	});
});

describe("messages and problem order", () => {
	const rules: VideoRules = {
		containers: ["mp4"],
		codecs: ["h264"],
		minDurationSeconds: 3,
		maxDurationSeconds: 1200,
		maxFileSizeBytes: 300_000_000,
		aspectRatios: ["9:16"],
		sizeRange: {
			minWidth: 360,
			maxWidth: 4096,
			minHeight: 360,
			maxHeight: 4096,
		},
		captionMaxLength: 100,
	};

	it("reports one sentence per broken rule, in the order of the rules", () => {
		const { ok, problems } = checkVideo({
			platform: "tiktok",
			rules,
			video: {
				container: "webm",
				videoCodec: "vp9",
				durationSeconds: 1201,
				sizeBytes: 300_000_001,
				width: 100,
				height: 100,
			},
		});
		expect(ok).toBe(false);
		expect(problems).toEqual([
			{ code: "container", message: "TikTok accepts MP4 only" },
			{ code: "codec", message: "TikTok accepts H.264 video only" },
			{ code: "too_long", message: "Too long for TikTok (max 20:00)" },
			{ code: "too_large", message: "File too large for TikTok (max 300 MB)" },
			{ code: "aspect_ratio", message: "Aspect ratio must be 9:16 for TikTok" },
			{
				code: "size_range",
				message: "Size must be 360 to 4096 pixels on each side for TikTok",
			},
		]);
	});

	it("says too short with the minimum", () => {
		expect(codes("bluesky", rules, { durationSeconds: 2 })[0]).toEqual({
			code: "too_short",
			message: "Too short for Bluesky (min 0:03)",
		});
	});

	it("names width and height separately when the ranges differ", () => {
		const uneven = {
			...rules,
			sizeRange: {
				minWidth: 100,
				maxWidth: 200,
				minHeight: 300,
				maxHeight: 400,
			},
		};
		expect(codes("x", uneven, { width: 50, height: 350 }).at(-1)?.message).toBe(
			"Width must be 100 to 200 and height 300 to 400 pixels for X",
		);
	});

	it("formats durations as m:ss and sizes in decimal MB", () => {
		expect(formatLimitDuration(1200)).toBe("20:00");
		expect(formatLimitDuration(0.5)).toBe("0:00.5");
		expect(formatLimitDuration(59.96)).toBe("1:00");
		expect(formatLimitDuration(43_200)).toBe("720:00");
		expect(formatLimitSize(300_000_000)).toBe("300 MB");
		expect(formatLimitSize(1024 ** 3)).toBe("1073.7 MB");
	});
});
