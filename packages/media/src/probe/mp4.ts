import { ascii, i32, u32, u64 } from "./binary";
import { type ByteReader, readExact } from "./byte-reader";
import { UnreadableVideoError } from "./errors";
import {
	MAX_CHILD_BOXES,
	MAX_FTYP_BYTES,
	MAX_MOOV_BYTES,
	MAX_TOP_LEVEL_BOXES,
} from "./limits";
import type {
	AudioCodec,
	VideoCodec,
	VideoContainer,
	VideoProbe,
} from "./types";

const LEGACY_QUICKTIME_FIRST_BOXES = new Set([
	"moov",
	"mdat",
	"wide",
	"free",
	"skip",
	"pnot",
]);

type BoxHeader = { type: string; headerSize: number; size: number };
type Box = { type: string; dataStart: number; end: number };

const bad = (detail: string) => new UnreadableVideoError("not_a_video", detail);

function parseBoxHeader(head: Uint8Array, available: number): BoxHeader {
	if (head.length < 8 || available < 8) {
		throw bad("truncated box header");
	}
	const size32 = u32(head, 0);
	const type = ascii(head, 4, 4);
	let headerSize = 8;
	let size = size32;
	if (size32 === 1) {
		if (head.length < 16 || available < 16) {
			throw bad("truncated box header");
		}
		headerSize = 16;
		size = u64(head, 8);
	} else if (size32 === 0) {
		size = available;
	}
	if (size < headerSize || size > available) {
		throw bad("box size is outside the file");
	}
	return { type, headerSize, size };
}

function childBoxes(buf: Uint8Array, start: number, end: number): Box[] {
	const boxes: Box[] = [];
	let offset = start;
	while (end - offset >= 8) {
		if (boxes.length >= MAX_CHILD_BOXES) {
			throw bad("too many child boxes");
		}
		const header = parseBoxHeader(
			buf.subarray(offset, Math.min(offset + 16, end)),
			end - offset,
		);
		boxes.push({
			type: header.type,
			dataStart: offset + header.headerSize,
			end: offset + header.size,
		});
		offset += header.size;
	}
	return boxes;
}

function find(boxes: Box[], type: string): Box | undefined {
	return boxes.find((box) => box.type === type);
}

function children(buf: Uint8Array, box: Box | undefined): Box[] {
	return box ? childBoxes(buf, box.dataStart, box.end) : [];
}

function need(box: Box, length: number): void {
	if (box.dataStart + length > box.end) {
		throw bad(`${box.type} box is too short`);
	}
}

function videoCodec(entry: string): VideoCodec {
	switch (entry) {
		case "avc1":
		case "avc3":
			return "h264";
		case "hvc1":
		case "hev1":
			return "h265";
		case "av01":
			return "av1";
		case "vp09":
			return "vp9";
		default:
			return "other";
	}
}

function audioCodec(entry: string): AudioCodec {
	switch (entry) {
		case "mp4a":
			return "aac";
		case "Opus":
			return "opus";
		default:
			return "other";
	}
}

function sampleEntryType(buf: Uint8Array, stbl: Box[]): string | null {
	const stsd = find(stbl, "stsd");
	if (
		!stsd ||
		stsd.dataStart + 16 > stsd.end ||
		u32(buf, stsd.dataStart + 4) < 1
	) {
		return null;
	}
	return ascii(buf, stsd.dataStart + 12, 4);
}

function mediaTimescale(buf: Uint8Array, mdia: Box[]): number {
	const mdhd = find(mdia, "mdhd");
	if (!mdhd) {
		return 0;
	}
	need(mdhd, 24);
	return u32(buf, mdhd.dataStart + (buf[mdhd.dataStart] === 1 ? 20 : 12));
}

function frameRate(
	buf: Uint8Array,
	stbl: Box[],
	timescale: number,
): number | null {
	const stts = find(stbl, "stts");
	if (!stts || timescale === 0) {
		return null;
	}
	need(stts, 8);
	const declared = u32(buf, stts.dataStart + 4);
	const entries = Math.min(
		declared,
		Math.floor((stts.end - stts.dataStart - 8) / 8),
	);
	let samples = 0;
	let delta = 0;
	for (let i = 0; i < entries; i++) {
		const count = u32(buf, stts.dataStart + 8 + i * 8);
		samples += count;
		delta += count * u32(buf, stts.dataStart + 12 + i * 8);
	}
	if (samples === 0 || delta === 0) {
		return null;
	}
	return Math.round(((samples * timescale) / delta) * 1000) / 1000;
}

function displaySize(
	buf: Uint8Array,
	tkhd: Box,
): { width: number; height: number } {
	const base = tkhd.dataStart + (buf[tkhd.dataStart] === 1 ? 52 : 40);
	need(tkhd, base + 44 - tkhd.dataStart);
	const a = i32(buf, base);
	const b = i32(buf, base + 4);
	const width = u32(buf, base + 36) / 65536;
	const height = u32(buf, base + 40) / 65536;
	const swap = Math.abs(b) > Math.abs(a);
	return {
		width: Math.round(swap ? height : width),
		height: Math.round(swap ? width : height),
	};
}

type TrackInfo = {
	handler: string;
	tkhd: Box | undefined;
	mdia: Box[];
	stbl: Box[];
};

function readTrack(buf: Uint8Array, trak: Box): TrackInfo | null {
	const parts = children(buf, trak);
	const mdia = children(buf, find(parts, "mdia"));
	const hdlr = find(mdia, "hdlr");
	if (!hdlr) {
		return null;
	}
	need(hdlr, 12);
	const stbl = children(buf, find(children(buf, find(mdia, "minf")), "stbl"));
	return {
		handler: ascii(buf, hdlr.dataStart + 8, 4),
		tkhd: find(parts, "tkhd"),
		mdia,
		stbl,
	};
}

function movieDuration(buf: Uint8Array, moov: Box[]): number {
	const mvhd = find(moov, "mvhd");
	if (!mvhd) {
		throw bad("no mvhd box");
	}
	const version = buf[mvhd.dataStart];
	need(mvhd, version === 1 ? 32 : 20);
	const timescale = u32(buf, mvhd.dataStart + (version === 1 ? 20 : 12));
	const duration =
		version === 1
			? u64(buf, mvhd.dataStart + 24)
			: u32(buf, mvhd.dataStart + 16);
	if (timescale === 0) {
		throw bad("movie timescale is 0");
	}
	if (duration > 0) {
		return duration / timescale;
	}
	const mvex = find(moov, "mvex");
	if (!mvex) {
		throw new UnreadableVideoError("no_duration");
	}
	const mehd = find(children(buf, mvex), "mehd");
	if (mehd) {
		need(mehd, buf[mehd.dataStart] === 1 ? 12 : 8);
		const fragment =
			buf[mehd.dataStart] === 1
				? u64(buf, mehd.dataStart + 4)
				: u32(buf, mehd.dataStart + 4);
		if (fragment > 0) {
			return fragment / timescale;
		}
	}
	throw new UnreadableVideoError("fragmented");
}

function parseMoov(buf: Uint8Array, container: VideoContainer): VideoProbe {
	const moov = childBoxes(buf, 0, buf.length);
	const durationSeconds = movieDuration(buf, moov);

	let video: TrackInfo | null = null;
	let audio: TrackInfo | null = null;
	for (const trak of moov.filter((box) => box.type === "trak")) {
		const track = readTrack(buf, trak);
		if (track?.handler === "vide" && !video) {
			video = track;
		} else if (track?.handler === "soun" && !audio) {
			audio = track;
		}
	}
	if (!video?.tkhd) {
		throw new UnreadableVideoError("no_video_track");
	}
	const { width, height } = displaySize(buf, video.tkhd);
	if (width === 0 || height === 0) {
		throw bad("video track has no size");
	}
	const videoEntry = sampleEntryType(buf, video.stbl);
	const audioEntry = audio ? sampleEntryType(buf, audio.stbl) : null;
	return {
		container,
		durationSeconds,
		width,
		height,
		videoCodec: videoEntry ? videoCodec(videoEntry) : "other",
		audioCodec: audio ? (audioEntry ? audioCodec(audioEntry) : "other") : null,
		frameRate: frameRate(buf, video.stbl, mediaTimescale(buf, video.mdia)),
	};
}

export async function probeMp4(
	reader: ByteReader,
	firstBytes: Uint8Array,
): Promise<VideoProbe> {
	let container: VideoContainer = "mp4";
	let offset = 0;
	for (
		let index = 0;
		index < MAX_TOP_LEVEL_BOXES && offset < reader.size;
		index++
	) {
		const remaining = reader.size - offset;
		const head =
			index === 0
				? firstBytes
				: await readExact(reader, offset, Math.min(16, remaining));
		const box = parseBoxHeader(head, remaining);
		if (index === 0 && box.type === "ftyp") {
			if (box.size > MAX_FTYP_BYTES || box.size < 16) {
				throw bad("invalid ftyp box");
			}
			const ftyp = await readExact(reader, offset, box.size);
			if (ascii(ftyp, box.headerSize, 4) === "qt  ") {
				container = "mov";
			}
		} else if (index === 0 && !LEGACY_QUICKTIME_FIRST_BOXES.has(box.type)) {
			throw bad("file does not start with ftyp");
		} else if (index === 0) {
			container = "mov";
		}
		if (box.type === "moov") {
			if (box.size > MAX_MOOV_BYTES) {
				throw new UnreadableVideoError("header_too_large");
			}
			const payload = await readExact(
				reader,
				offset + box.headerSize,
				box.size - box.headerSize,
			);
			return parseMoov(payload, container);
		}
		offset += box.size;
	}
	throw bad("no moov box");
}
