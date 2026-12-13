import { describe, expect, it } from "vitest";
import { bufferReader } from "./byte-reader";
import { probeVideo } from "./probe-video";
import {
	faststartMp4,
	moovLastMp4,
	mov,
	rotatedMp4,
	webm,
} from "./real-fixtures";

const probe = (data: Uint8Array) => probeVideo(bufferReader(data));

describe("files written by ffmpeg", () => {
	it("reads an MP4 with moov first and with moov last", async () => {
		for (const data of [faststartMp4, moovLastMp4]) {
			expect(await probe(data)).toMatchObject({
				container: "mp4",
				width: 160,
				height: 90,
				videoCodec: "h264",
				audioCodec: "aac",
				frameRate: 25,
			});
		}
	});

	it("reads a MOV", async () => {
		expect(await probe(mov)).toMatchObject({
			container: "mov",
			width: 160,
			height: 90,
		});
	});

	it("reads a WebM", async () => {
		expect(await probe(webm)).toMatchObject({
			container: "webm",
			width: 160,
			height: 90,
			videoCodec: "vp9",
			audioCodec: "opus",
		});
	});

	it("applies the rotation of a rotated MP4", async () => {
		expect(await probe(rotatedMp4)).toMatchObject({
			width: 90,
			height: 160,
			audioCodec: null,
		});
	});
});
