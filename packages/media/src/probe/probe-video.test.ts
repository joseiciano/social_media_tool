import { describe, expect, it } from "vitest";
import { bufferReader } from "./byte-reader";
import { UnreadableVideoError, type UnreadableVideoReason } from "./errors";
import { probeVideo } from "./probe-video";
import { buildMp4, buildWebm } from "./test-builders";

const probe = (bytes: Uint8Array) => probeVideo(bufferReader(bytes));

async function reasonOf(bytes: Uint8Array): Promise<UnreadableVideoReason> {
	try {
		await probe(bytes);
	} catch (error) {
		if (error instanceof UnreadableVideoError) {
			return error.reason;
		}
		throw error;
	}
	throw new Error("expected the probe to reject");
}

describe("MP4 and MOV", () => {
	const expected = {
		container: "mp4",
		durationSeconds: 10,
		width: 1920,
		height: 1080,
		videoCodec: "h264",
		audioCodec: "aac",
		frameRate: 30,
	};

	it("reads every field with moov last", async () => {
		expect(await probe(buildMp4())).toEqual(expected);
	});

	it("reads every field with moov first", async () => {
		expect(await probe(buildMp4({ moovFirst: true }))).toEqual(expected);
	});

	it("reports the mov container for the qt brand", async () => {
		expect((await probe(buildMp4({ brand: "qt  " }))).container).toBe("mov");
	});

	it("swaps width and height for a 90 and 270 degree rotation only", async () => {
		const portrait = { width: 1080, height: 1920 };
		expect(await probe(buildMp4({ rotation: 90 }))).toMatchObject(portrait);
		expect(await probe(buildMp4({ rotation: 270 }))).toMatchObject(portrait);
		expect(await probe(buildMp4({ rotation: 180 }))).toMatchObject({
			width: 1920,
			height: 1080,
		});
	});

	it("rounds a fixed-point size that is not a whole number", async () => {
		expect(
			await probe(buildMp4({ width: 1920.4, height: 1080.6 })),
		).toMatchObject({
			width: 1920,
			height: 1081,
		});
	});

	it("reads the frame rate from stts and a fractional duration", async () => {
		const result = await probe(
			buildMp4({ frameRate: 29.97, durationSeconds: 12.5 }),
		);
		expect(result.frameRate).toBeCloseTo(29.97, 2);
		expect(result.durationSeconds).toBe(12.5);
	});

	it.each([
		["h264", "h264"],
		["h264b", "h264"],
		["h265", "h265"],
		["h265b", "h265"],
		["av1", "av1"],
		["vp9", "vp9"],
		["other", "other"],
	])("maps the %s sample entry to %s", async (codec, name) => {
		expect((await probe(buildMp4({ codec }))).videoCodec).toBe(name);
	});

	it("finds the video track whichever order the tracks come in", async () => {
		expect(await probe(buildMp4({ audioFirst: true }))).toEqual(expected);
	});

	it("returns a null audio codec when there is no audio track", async () => {
		expect((await probe(buildMp4({ audio: null }))).audioCodec).toBeNull();
	});

	it("accepts a 64-bit box size and a box of size 0", async () => {
		expect(await probe(buildMp4({ largeMdatHeader: true }))).toEqual(expected);
		expect(await probe(buildMp4({ mdatToEnd: true, moovFirst: true }))).toEqual(
			expected,
		);
	});

	it("accepts a fragmented file whose mehd has a duration", async () => {
		const bytes = buildMp4({ fragmented: true, fragmentDurationSeconds: 8 });
		expect((await probe(bytes)).durationSeconds).toBe(8);
	});
});

describe("legacy QuickTime", () => {
	it("reads a file with no ftyp that starts with moov as mov", async () => {
		const bytes = buildMp4({ moovFirst: true });
		const ftypSize = new DataView(bytes.buffer).getUint32(0);
		expect(await probe(bytes.slice(ftypSize))).toMatchObject({
			container: "mov",
			width: 1920,
		});
	});

	it("rejects a file that starts with an unknown box", async () => {
		const bytes = buildMp4();
		bytes.set(new TextEncoder().encode("abcd"), 4);
		expect(await reasonOf(bytes)).toBe("not_a_video");
	});
});

describe("WebM", () => {
	it("reads every field", async () => {
		expect(await probe(buildWebm())).toEqual({
			container: "webm",
			durationSeconds: 10,
			width: 1280,
			height: 720,
			videoCodec: "vp9",
			audioCodec: "opus",
			frameRate: 30,
		});
	});

	it("reads a Segment of unknown size", async () => {
		expect(await probe(buildWebm({ unknownSegmentSize: true }))).toMatchObject({
			durationSeconds: 10,
			width: 1280,
		});
	});

	it("reads 4-byte and 8-byte durations with a non-default timecode scale", async () => {
		for (const durationBytes of [4, 8] as const) {
			const result = await probe(
				buildWebm({
					durationBytes,
					timecodeScale: 500_000,
					durationSeconds: 7.5,
				}),
			);
			expect(result.durationSeconds).toBeCloseTo(7.5, 5);
		}
	});

	it.each([
		["V_VP8", "vp8"],
		["V_VP9", "vp9"],
		["V_AV1", "av1"],
		["V_MPEG4/ISO/AVC", "other"],
	])("maps %s to %s", async (videoCodec, name) => {
		expect((await probe(buildWebm({ videoCodec }))).videoCodec).toBe(name);
	});

	it("maps vorbis audio and a missing audio track", async () => {
		expect((await probe(buildWebm({ audio: "A_VORBIS" }))).audioCodec).toBe(
			"vorbis",
		);
		expect((await probe(buildWebm({ audio: null }))).audioCodec).toBeNull();
	});
});

describe("rejections", () => {
	it("rejects a text file", async () => {
		const text = new TextEncoder().encode(
			"hello, this is not a video file at all",
		);
		expect(await reasonOf(text)).toBe("not_a_video");
	});

	it("rejects an empty file and a tiny file", async () => {
		expect(await reasonOf(new Uint8Array(0))).toBe("not_a_video");
		expect(await reasonOf(new Uint8Array([0, 0, 0, 8]))).toBe("not_a_video");
	});

	it("rejects MP4 and WebM files with no video track", async () => {
		expect(await reasonOf(buildMp4({ noVideo: true }))).toBe("no_video_track");
		expect(await reasonOf(buildWebm({ noVideo: true }))).toBe("no_video_track");
	});

	it("rejects a duration of 0", async () => {
		expect(await reasonOf(buildMp4({ durationSeconds: 0 }))).toBe(
			"no_duration",
		);
		expect(await reasonOf(buildWebm({ durationSeconds: null }))).toBe(
			"no_duration",
		);
	});

	it("rejects a fragmented MP4", async () => {
		expect(await reasonOf(buildMp4({ fragmented: true }))).toBe("fragmented");
	});

	it("rejects Matroska", async () => {
		expect(await reasonOf(buildWebm({ docType: "matroska" }))).toBe(
			"unsupported_container",
		);
	});

	it("rejects a moov over 32 MiB without reading it", async () => {
		const bytes = buildMp4({ moovPadBytes: 33 * 1024 * 1024 });
		let bytesRead = 0;
		const base = bufferReader(bytes);
		const counting = {
			size: base.size,
			async read(offset: number, length: number) {
				const result = await base.read(offset, length);
				bytesRead += result.length;
				return result;
			},
		};
		await expect(probeVideo(counting)).rejects.toMatchObject({
			reason: "header_too_large",
		});
		expect(bytesRead).toBeLessThan(1024);
	});

	it("rejects a box whose size passes the end of the file", async () => {
		const bytes = buildMp4();
		const view = new DataView(bytes.buffer);
		const ftypSize = view.getUint32(0);
		view.setUint32(ftypSize, 0x7fffffff);
		expect(await reasonOf(bytes)).toBe("not_a_video");
	});

	it("rejects a 64-bit box size that cannot fit", async () => {
		const bytes = buildMp4({ largeMdatHeader: true });
		const ftypSize = new DataView(bytes.buffer).getUint32(0);
		new DataView(bytes.buffer).setUint32(ftypSize + 8, 0x7fffffff);
		expect(await reasonOf(bytes)).toBe("not_a_video");
	});

	it("rejects truncated files", async () => {
		const mp4 = buildMp4();
		expect(await reasonOf(mp4.slice(0, mp4.length - 20))).toBe("not_a_video");
		expect(await reasonOf(mp4.slice(0, 20))).toBe("not_a_video");
		const webm = buildWebm();
		expect(await reasonOf(webm.slice(0, 30))).toBe("not_a_video");
		expect(await reasonOf(webm.slice(0, webm.length - 100))).toBe(
			"not_a_video",
		);
	});

	it("rejects a WebM whose Tracks are past the 64 KiB window", async () => {
		expect(await reasonOf(buildWebm({ voidBytes: 70_000 }))).toBe(
			"header_too_large",
		);
	});
});
