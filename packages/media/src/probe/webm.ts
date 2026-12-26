import { ascii, f32, f64, u8 } from "./binary";
import { type ByteReader, readExact } from "./byte-reader";
import { UnreadableVideoError } from "./errors";
import { WEBM_HEADER_WINDOW_BYTES } from "./limits";
import type { AudioCodec, VideoCodec, VideoProbe } from "./types";

const ID_EBML = 0x1a45dfa3;
const ID_DOC_TYPE = 0x4282;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_DURATION = 0x4489;
const ID_TRACKS = 0x1654ae6b;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_TYPE = 0x83;
const ID_CODEC_ID = 0x86;
const ID_DEFAULT_DURATION = 0x23e383;
const ID_VIDEO = 0xe0;
const ID_PIXEL_WIDTH = 0xb0;
const ID_PIXEL_HEIGHT = 0xba;
const ID_CLUSTER = 0x1f43c3b3;

const DEFAULT_TIMECODE_SCALE = 1_000_000;

type Element = { id: number; dataStart: number; end: number; unknown: boolean };

const bad = (detail: string) => new UnreadableVideoError("not_a_video", detail);

function readElements(
	buf: Uint8Array,
	start: number,
	end: number,
	fileEnd: number,
	max = Number.POSITIVE_INFINITY,
): Element[] {
	const elements: Element[] = [];
	let offset = start;
	while (offset < end && elements.length < max) {
		const first = u8(buf, offset);
		const idLength = Math.clz32(first) - 24 + 1;
		if (first === 0 || idLength > 4 || offset + idLength > end) {
			throw bad("invalid element id");
		}
		let id = 0;
		for (let i = 0; i < idLength; i++) {
			id = id * 256 + u8(buf, offset + i);
		}
		const sizeStart = offset + idLength;
		const sizeFirst = u8(buf, sizeStart);
		const sizeLength = Math.clz32(sizeFirst) - 24 + 1;
		if (sizeFirst === 0 || sizeStart + sizeLength > end) {
			throw bad("invalid element size");
		}
		let size = sizeFirst & (0xff >> sizeLength);
		let allOnes = size === 0xff >> sizeLength;
		for (let i = 1; i < sizeLength; i++) {
			const byte = u8(buf, sizeStart + i);
			size = size * 256 + byte;
			allOnes = allOnes && byte === 0xff;
		}
		const dataStart = sizeStart + sizeLength;
		if (allOnes) {
			elements.push({ id, dataStart, end: fileEnd, unknown: true });
			break;
		}
		if (!Number.isSafeInteger(size) || dataStart + size > fileEnd) {
			throw bad("element size is outside the file");
		}
		elements.push({ id, dataStart, end: dataStart + size, unknown: false });
		offset = dataStart + size;
	}
	return elements;
}

function uint(buf: Uint8Array, element: Element): number {
	const length = element.end - element.dataStart;
	if (length > 8) {
		throw bad("unsupported integer size");
	}
	let value = 0;
	for (let i = 0; i < length; i++) {
		value = value * 256 + u8(buf, element.dataStart + i);
	}
	if (!Number.isSafeInteger(value)) {
		throw bad("integer too large");
	}
	return value;
}

function float(buf: Uint8Array, element: Element): number {
	const length = element.end - element.dataStart;
	if (length === 4) {
		return f32(buf, element.dataStart);
	}
	if (length === 8) {
		return f64(buf, element.dataStart);
	}
	throw bad("unsupported float size");
}

function text(buf: Uint8Array, element: Element): string {
	return ascii(buf, element.dataStart, element.end - element.dataStart);
}

function videoCodec(codecId: string): VideoCodec {
	switch (codecId) {
		case "V_VP8":
			return "vp8";
		case "V_VP9":
			return "vp9";
		case "V_AV1":
			return "av1";
		default:
			return "other";
	}
}

function audioCodec(codecId: string): AudioCodec {
	switch (codecId) {
		case "A_OPUS":
			return "opus";
		case "A_VORBIS":
			return "vorbis";
		default:
			return "other";
	}
}

type WebmVideo = {
	width: number;
	height: number;
	codec: VideoCodec;
	frameRate: number | null;
};

function parseTracks(
	buf: Uint8Array,
	tracks: Element,
	fileEnd: number,
): { video: WebmVideo | null; audio: AudioCodec | null } {
	let video: WebmVideo | null = null;
	let audio: AudioCodec | null = null;
	for (const entry of readElements(
		buf,
		tracks.dataStart,
		tracks.end,
		fileEnd,
	)) {
		if (entry.id !== ID_TRACK_ENTRY) {
			continue;
		}
		let type = 0;
		let codecId = "";
		let defaultDuration = 0;
		let width = 0;
		let height = 0;
		for (const field of readElements(
			buf,
			entry.dataStart,
			entry.end,
			fileEnd,
		)) {
			if (field.id === ID_TRACK_TYPE) {
				type = uint(buf, field);
			} else if (field.id === ID_CODEC_ID) {
				codecId = text(buf, field);
			} else if (field.id === ID_DEFAULT_DURATION) {
				defaultDuration = uint(buf, field);
			} else if (field.id === ID_VIDEO) {
				for (const dim of readElements(
					buf,
					field.dataStart,
					field.end,
					fileEnd,
				)) {
					if (dim.id === ID_PIXEL_WIDTH) {
						width = uint(buf, dim);
					} else if (dim.id === ID_PIXEL_HEIGHT) {
						height = uint(buf, dim);
					}
				}
			}
		}
		if (type === 1 && !video) {
			video = {
				width,
				height,
				codec: videoCodec(codecId),
				frameRate:
					defaultDuration > 0
						? Math.round((1e9 / defaultDuration) * 1000) / 1000
						: null,
			};
		} else if (type === 2 && audio === null) {
			audio = audioCodec(codecId);
		}
	}
	return { video, audio };
}

export async function probeWebm(reader: ByteReader): Promise<VideoProbe> {
	const windowLength = Math.min(reader.size, WEBM_HEADER_WINDOW_BYTES);
	const buf = await readExact(reader, 0, windowLength);
	const truncatedWindow = windowLength < reader.size;
	const outsideWindow = () =>
		truncatedWindow
			? new UnreadableVideoError("header_too_large")
			: bad("file is truncated");

	const top = readElements(buf, 0, windowLength, reader.size, 2);
	const ebml = top[0];
	if (!ebml || ebml.id !== ID_EBML || ebml.end > windowLength) {
		throw bad("no EBML header");
	}
	const docType = readElements(buf, ebml.dataStart, ebml.end, ebml.end).find(
		(element) => element.id === ID_DOC_TYPE,
	);
	if (!docType) {
		throw bad("no DocType");
	}
	if (text(buf, docType) !== "webm") {
		throw new UnreadableVideoError("unsupported_container", text(buf, docType));
	}
	const segment = top[1];
	if (!segment || segment.id !== ID_SEGMENT) {
		throw bad("no Segment");
	}

	let timecodeScale = DEFAULT_TIMECODE_SCALE;
	let duration: number | null = null;
	let tracks: ReturnType<typeof parseTracks> | null = null;
	let offset = segment.dataStart;
	while (offset < windowLength && !(duration !== null && tracks)) {
		const [element] = readElements(buf, offset, windowLength, reader.size, 1);
		if (!element || element.id === ID_CLUSTER) {
			break;
		}
		if (element.unknown) {
			throw bad("unknown size element");
		}
		if (element.end > windowLength) {
			throw outsideWindow();
		}
		if (element.id === ID_INFO) {
			for (const field of readElements(
				buf,
				element.dataStart,
				element.end,
				element.end,
			)) {
				if (field.id === ID_TIMECODE_SCALE) {
					timecodeScale = uint(buf, field);
				} else if (field.id === ID_DURATION) {
					duration = float(buf, field);
				}
			}
		} else if (element.id === ID_TRACKS) {
			tracks = parseTracks(buf, element, element.end);
		}
		offset = element.end;
	}
	if (duration === null || !tracks) {
		if (offset >= windowLength && truncatedWindow) {
			throw outsideWindow();
		}
	}
	if (!tracks?.video) {
		throw new UnreadableVideoError("no_video_track");
	}
	const durationSeconds = ((duration ?? 0) * timecodeScale) / 1e9;
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
		throw new UnreadableVideoError("no_duration");
	}
	if (tracks.video.width === 0 || tracks.video.height === 0) {
		throw bad("video track has no size");
	}
	return {
		container: "webm",
		durationSeconds,
		width: tracks.video.width,
		height: tracks.video.height,
		videoCodec: tracks.video.codec,
		audioCodec: tracks.audio,
		frameRate: tracks.video.frameRate,
	};
}
