import { env } from "cloudflare:workers";
import type { PlatformId } from "@app/connections";
import { describe, expect, it, vi } from "vitest";
import type { CheckedVideo } from "./check-video";
import {
	checkedPlatforms,
	checkVideoForPlatform,
	checkVideoOnAllPlatforms,
	rulesFor,
} from "./rules-for";

vi.mock("@app/connections", async (importOriginal) => {
	const original = await importOriginal<typeof import("@app/connections")>();
	return { ...original, getAdapter: vi.fn(original.getAdapter) };
});

const on = { ...env, DEV_ROUTES: "1" };
const off = { ...env, DEV_ROUTES: "0" };

const FITS: CheckedVideo = {
	container: "mp4",
	videoCodec: "h264",
	durationSeconds: 30,
	sizeBytes: 10_000_000,
	width: 640,
	height: 360,
};

describe("rulesFor", () => {
	it("returns the Fake adapter's rules for the fake platform", () => {
		expect(rulesFor(on, "fake")).toMatchObject({
			containers: ["mp4"],
			codecs: ["h264"],
			minDurationSeconds: 1,
			maxDurationSeconds: 600,
			maxFileSizeBytes: 1024 ** 3,
		});
	});

	it("returns nothing for a platform with no adapter, and does not throw", () => {
		expect(rulesFor(on, "nope" as PlatformId)).toBeUndefined();
		expect(rulesFor(off, "fake")).toBeUndefined();
		expect(rulesFor(off, "fake", "buffer")).toBeUndefined();
	});

	it("with via buffer reads the buffer adapter's rules for the platform, not the platform's own", async () => {
		const connections = await import("@app/connections");
		const { getAdapter: original } =
			await vi.importActual<typeof import("@app/connections")>(
				"@app/connections",
			);
		const own = rulesFor(on, "fake");
		if (!own) throw new Error("fake rules missing");
		const bufferRules = { ...own, maxDurationSeconds: 60 };
		vi.mocked(connections.getAdapter).mockImplementation((id, e) => {
			const adapter = original(id, e);
			return id === "buffer"
				? { ...adapter, videoRules: () => bufferRules }
				: adapter;
		});
		try {
			expect(rulesFor(on, "fake", "buffer")).toEqual(bufferRules);
			expect(rulesFor(on, "fake", "api")).toEqual(own);
			const video = { ...FITS, durationSeconds: 61 };
			expect(
				checkVideoForPlatform(on, video, "fake", "buffer")?.problems.map(
					(p) => p.code,
				),
			).toEqual(["too_long"]);
			expect(checkVideoForPlatform(on, video, "fake", "api")?.ok).toBe(true);
		} finally {
			vi.mocked(connections.getAdapter).mockImplementation(original);
		}
	});
});

describe("checkVideoForPlatform", () => {
	it("passes a video that fits", () => {
		expect(checkVideoForPlatform(on, FITS, "fake")).toEqual({
			ok: true,
			problems: [],
		});
	});

	it("returns the Fake adapter's problems for a video that is too long, too large and the wrong size", () => {
		const result = checkVideoForPlatform(
			on,
			{
				...FITS,
				durationSeconds: 700,
				sizeBytes: 1024 ** 3 + 1,
				width: 5000,
				height: 5000,
			},
			"fake",
		);
		expect(result?.problems).toEqual([
			{ code: "too_long", message: "Too long for Fake (max 10:00)" },
			{ code: "too_large", message: "File too large for Fake (max 1073.7 MB)" },
			{
				code: "size_range",
				message: "Size must be 1 to 4096 pixels on each side for Fake",
			},
		]);
	});

	it("with via buffer returns the problems of the buffer adapter's rules", () => {
		const long = { ...FITS, durationSeconds: 601 };
		expect(checkVideoForPlatform(on, long, "fake", "buffer")?.problems).toEqual(
			[{ code: "too_long", message: "Too long for Fake (max 10:00)" }],
		);
		expect(checkVideoForPlatform(off, long, "fake", "buffer")).toBeUndefined();
	});

	it("matches rule names MP4 and H.264 to a probe's mp4 and h264", () => {
		expect(rulesFor(on, "fake")?.containers).toEqual(["mp4"]);
		expect(checkVideoForPlatform(on, FITS, "fake")?.ok).toBe(true);
		expect(
			checkVideoForPlatform(on, { ...FITS, container: "mov" }, "fake")
				?.problems,
		).toEqual([{ code: "container", message: "Fake accepts MP4 only" }]);
	});

	it("returns nothing for a platform with no adapter", () => {
		expect(
			checkVideoForPlatform(on, FITS, "nope" as PlatformId),
		).toBeUndefined();
	});
});

describe("checks on every registered platform", () => {
	it("has one check per registered platform; Fake joins only when it is on", () => {
		expect(checkedPlatforms(on)).toEqual([
			"linkedin",
			"x",
			"tiktok",
			"bluesky",
			"youtube",
			"fake",
		]);
		expect(checkVideoOnAllPlatforms(on, FITS)).toEqual([
			{ platform: "linkedin", name: "LinkedIn", ok: true, problems: [] },
			{ platform: "x", name: "X", ok: true, problems: [] },
			{ platform: "tiktok", name: "TikTok", ok: true, problems: [] },
			{ platform: "bluesky", name: "Bluesky", ok: true, problems: [] },
			{ platform: "youtube", name: "YouTube", ok: true, problems: [] },
			{ platform: "fake", name: "Fake", ok: true, problems: [] },
		]);
		expect(checkedPlatforms(off)).toEqual([
			"linkedin",
			"x",
			"tiktok",
			"bluesky",
			"youtube",
		]);
	});
});

describe("Bluesky limits", () => {
	it("gives too long for a 4-minute video and ok for a 40 MB mp4", () => {
		expect(
			checkVideoForPlatform(on, { ...FITS, durationSeconds: 240 }, "bluesky")
				?.problems,
		).toEqual([
			{ code: "too_long", message: expect.stringContaining("Too long") },
		]);
		expect(
			checkVideoForPlatform(
				on,
				{ ...FITS, sizeBytes: 40_000_000, durationSeconds: 40 },
				"bluesky",
			),
		).toEqual({ ok: true, problems: [] });
	});
});

describe("YouTube limits", () => {
	it("gives too long for a 13-hour video and ok for a 40 MB mp4", () => {
		expect(
			checkVideoForPlatform(
				on,
				{ ...FITS, durationSeconds: 13 * 3600 },
				"youtube",
			)?.problems,
		).toEqual([
			{ code: "too_long", message: expect.stringContaining("Too long") },
		]);
		expect(
			checkVideoForPlatform(
				on,
				{ ...FITS, sizeBytes: 40_000_000, durationSeconds: 40 },
				"youtube",
			),
		).toEqual({ ok: true, problems: [] });
	});

	it("accepts mov and webm containers", () => {
		for (const container of ["mov", "webm"]) {
			expect(
				checkVideoForPlatform(on, { ...FITS, container }, "youtube")?.ok,
			).toBe(true);
		}
	});
});

describe("LinkedIn limits", () => {
	it("gives too long for a 31-minute video and ok for a 40 MB mp4", () => {
		expect(
			checkVideoForPlatform(
				on,
				{ ...FITS, durationSeconds: 31 * 60 },
				"linkedin",
			)?.problems,
		).toEqual([
			{ code: "too_long", message: expect.stringContaining("Too long") },
		]);
		expect(
			checkVideoForPlatform(
				on,
				{ ...FITS, sizeBytes: 40_000_000, durationSeconds: 40 },
				"linkedin",
			),
		).toEqual({ ok: true, problems: [] });
	});

	it("rejects a 2-second video and a mov", () => {
		expect(
			checkVideoForPlatform(on, { ...FITS, durationSeconds: 2 }, "linkedin")
				?.ok,
		).toBe(false);
		expect(
			checkVideoForPlatform(on, { ...FITS, container: "mov" }, "linkedin")?.ok,
		).toBe(false);
	});
});

describe("X limits", () => {
	it("gives too long for a 21-minute video and ok for a 20-minute 500 MB mp4", () => {
		expect(
			checkVideoForPlatform(on, { ...FITS, durationSeconds: 21 * 60 }, "x")
				?.problems,
		).toEqual([
			{ code: "too_long", message: expect.stringContaining("Too long") },
		]);
		expect(
			checkVideoForPlatform(
				on,
				{ ...FITS, sizeBytes: 500_000_000, durationSeconds: 1200 },
				"x",
			),
		).toEqual({ ok: true, problems: [] });
	});

	it("rejects a 0.4-second video, a 513 MB file and a mov", () => {
		for (const video of [
			{ ...FITS, durationSeconds: 0.4 },
			{ ...FITS, sizeBytes: 513_000_000 },
			{ ...FITS, container: "mov" },
		]) {
			expect(checkVideoForPlatform(on, video, "x")?.ok).toBe(false);
		}
	});
});

describe("TikTok limits", () => {
	it("accepts a 10-minute mov and rejects 2 seconds, 11 minutes, a 359 px side and an avi", () => {
		expect(
			checkVideoForPlatform(
				on,
				{ ...FITS, durationSeconds: 600, container: "mov" },
				"tiktok",
			),
		).toEqual({ ok: true, problems: [] });
		for (const video of [
			{ ...FITS, durationSeconds: 2 },
			{ ...FITS, durationSeconds: 601 },
			{ ...FITS, width: 359 },
			{ ...FITS, container: "avi" },
		]) {
			expect(checkVideoForPlatform(on, video, "tiktok")?.ok).toBe(false);
		}
	});
});
