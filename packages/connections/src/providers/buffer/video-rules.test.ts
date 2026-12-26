import { describe, expect, it } from "vitest";
import type { ProviderAdapter } from "../../contract/adapter";
import type { VideoRules } from "../../contract/types";
import { createBufferAdapter } from "./create-buffer-adapter";
import {
	BUFFER_CONTAINERS,
	BUFFER_MAX_FILE_SIZE_BYTES,
	countGraphemes,
	joinVideoRules,
} from "./video-rules";

const base: VideoRules = {
	containers: ["mp4"],
	codecs: [],
	minDurationSeconds: 3,
	maxDurationSeconds: 1200,
	maxFileSizeBytes: 600_000_000,
	aspectRatios: ["9:16"],
	sizeRange: { minWidth: 1, maxWidth: 2, minHeight: 3, maxHeight: 4 },
	captionMaxLength: 150,
};

describe("joinVideoRules", () => {
	it.each([
		["one container", ["mp4"], ["mp4"]],
		["any container", [], BUFFER_CONTAINERS],
		["a shared subset", ["mp4", "mkv", "webm"], ["mp4", "webm"]],
		["no shared container keeps the platform's", ["mkv"], ["mkv"]],
	])("containers: %s", (_name, platform, expected) => {
		expect(
			joinVideoRules({ ...base, containers: platform }).containers,
		).toEqual(expected);
	});

	it("codecs: the platform's list, since Buffer has no codec rule", () => {
		expect(joinVideoRules({ ...base, codecs: ["h264"] }).codecs).toEqual([
			"h264",
		]);
		expect(joinVideoRules(base).codecs).toEqual([]);
	});

	it.each([
		[600_000_000, 600_000_000],
		[4_000_000_000, BUFFER_MAX_FILE_SIZE_BYTES],
		[BUFFER_MAX_FILE_SIZE_BYTES, BUFFER_MAX_FILE_SIZE_BYTES],
	])("file size: platform %i gives %i", (platform, expected) => {
		expect(
			joinVideoRules({ ...base, maxFileSizeBytes: platform }).maxFileSizeBytes,
		).toBe(expected);
	});

	it("duration and the rest come from the platform", () => {
		const joined = joinVideoRules(base);
		expect(joined.minDurationSeconds).toBe(3);
		expect(joined.maxDurationSeconds).toBe(1200);
		expect(joined.aspectRatios).toEqual(["9:16"]);
		expect(joined.sizeRange).toEqual(base.sizeRange);
		expect(joined.captionMaxLength).toBe(150);
	});
});

describe("Buffer adapter rules and caption count", () => {
	const fake = (
		platform: "x" | "bluesky",
		extra: Partial<ProviderAdapter> = {},
	) =>
		({
			platforms: [platform],
			videoRules: () => base,
			...extra,
		}) as unknown as ProviderAdapter;
	const adapter = createBufferAdapter({
		directAdapters: [
			fake("x", { countCaption: (_platform, text) => text.length * 2 }),
			fake("bluesky"),
		],
	});

	it("joins the platform's rules", () => {
		expect(adapter.videoRules("x")).toEqual(joinVideoRules(base));
	});

	it("delegates the count to the platform adapter", () => {
		expect(adapter.countCaption("x", "abc")).toBe(6);
	});

	it("counts graphemes when the platform has no count", () => {
		expect(adapter.countCaption("bluesky", "a👨‍👩‍👧é")).toBe(3);
		expect(countGraphemes("")).toBe(0);
	});
});
