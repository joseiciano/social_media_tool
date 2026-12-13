export type BuildMp4Options = {
	moovFirst?: boolean;
	brand?: string;
	durationSeconds?: number;
	width?: number;
	height?: number;
	rotation?: 0 | 90 | 180 | 270;
	codec?: string;
	frameRate?: number;
	audio?: string | null;
	audioFirst?: boolean;
	noVideo?: boolean;
	fragmented?: boolean;
	fragmentDurationSeconds?: number;
	largeMdatHeader?: boolean;
	mdatToEnd?: boolean;
	extraBytes?: number;
	moovPadBytes?: number;
};

export type Mp4Parts = {
	ftyp: Uint8Array;
	mdatHeader: Uint8Array;
	mdatPayloadLength: number;
	moov: Uint8Array;
};

const MEDIA_TIMESCALE = 30000;
const MDAT_FILLER_BYTES = 16;

function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function u32(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, value >>> 0);
	return out;
}

function i32(value: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setInt32(0, value);
	return out;
}

function u64(value: number): Uint8Array {
	return concat(u32(Math.floor(value / 2 ** 32)), u32(value % 2 ** 32));
}

function fourcc(text: string): Uint8Array {
	return new TextEncoder().encode(text.padEnd(4, " ").slice(0, 4));
}

function zeros(length: number): Uint8Array {
	return new Uint8Array(length);
}

function box(type: string, ...payload: Uint8Array[]): Uint8Array {
	const body = concat(...payload);
	return concat(u32(8 + body.length), fourcc(type), body);
}

function fullBox(
	type: string,
	version: number,
	...payload: Uint8Array[]
): Uint8Array {
	return box(type, new Uint8Array([version, 0, 0, 0]), ...payload);
}

const MATRICES: Record<number, [number, number, number, number]> = {
	0: [0x10000, 0, 0, 0x10000],
	90: [0, 0x10000, -0x10000, 0],
	180: [-0x10000, 0, 0, -0x10000],
	270: [0, -0x10000, 0x10000, 0],
};

function tkhd(
	width: number,
	height: number,
	rotation: 0 | 90 | 180 | 270,
): Uint8Array {
	const [a, b, c, d] = MATRICES[rotation] ?? [0x10000, 0, 0, 0x10000];
	return box(
		"tkhd",
		new Uint8Array([0, 0, 0, 3]),
		zeros(20),
		zeros(8),
		zeros(8),
		i32(a),
		i32(b),
		zeros(4),
		i32(c),
		i32(d),
		zeros(4),
		zeros(4),
		zeros(4),
		i32(0x40000000),
		u32(Math.round(width * 65536)),
		u32(Math.round(height * 65536)),
	);
}

function track(options: {
	handler: "vide" | "soun";
	entry: string;
	width: number;
	height: number;
	rotation: 0 | 90 | 180 | 270;
	durationSeconds: number;
	frameRate: number;
}): Uint8Array {
	const delta = Math.round(MEDIA_TIMESCALE / options.frameRate);
	const count = Math.round((options.durationSeconds * MEDIA_TIMESCALE) / delta);
	const mdhd = fullBox(
		"mdhd",
		0,
		zeros(8),
		u32(MEDIA_TIMESCALE),
		u32(count * delta),
		zeros(4),
	);
	const hdlr = fullBox(
		"hdlr",
		0,
		zeros(4),
		fourcc(options.handler),
		zeros(12),
		zeros(1),
	);
	const entryBody = zeros(options.handler === "vide" ? 78 : 28);
	const stsd = fullBox(
		"stsd",
		0,
		u32(1),
		u32(8 + entryBody.length),
		fourcc(options.entry),
		entryBody,
	);
	const stts = fullBox("stts", 0, u32(1), u32(count), u32(delta));
	const stbl = box("stbl", stsd, stts);
	const mdia = box("mdia", mdhd, hdlr, box("minf", stbl));
	const edts = box("edts", fullBox("elst", 0, u32(0)));
	return box(
		"trak",
		tkhd(
			options.handler === "vide" ? options.width : 0,
			options.handler === "vide" ? options.height : 0,
			options.rotation,
		),
		edts,
		mdia,
	);
}

const VIDEO_ENTRIES: Record<string, string> = {
	h264: "avc1",
	h264b: "avc3",
	h265: "hvc1",
	h265b: "hev1",
	av1: "av01",
	vp9: "vp09",
	other: "mp4v",
};

export function buildMp4Parts(options: BuildMp4Options = {}): Mp4Parts {
	const durationSeconds = options.durationSeconds ?? 10;
	const width = options.width ?? 1920;
	const height = options.height ?? 1080;
	const rotation = options.rotation ?? 0;
	const frameRate = options.frameRate ?? 30;
	const videoEntry =
		VIDEO_ENTRIES[options.codec ?? "h264"] ?? options.codec ?? "avc1";
	const audio = options.audio === undefined ? "mp4a" : options.audio;

	const ftyp = box(
		"ftyp",
		fourcc(options.brand ?? "isom"),
		u32(0),
		fourcc(options.brand ?? "isom"),
	);
	const mvhdDuration = options.fragmented
		? 0
		: Math.round(durationSeconds * 1000);
	const mvhd = fullBox(
		"mvhd",
		0,
		zeros(8),
		u32(1000),
		u32(mvhdDuration),
		i32(0x10000),
		zeros(2 + 2 + 8),
		zeros(36),
		zeros(24),
		u32(3),
	);
	const trackShared = { width, height, rotation, durationSeconds, frameRate };
	const videoTrack = options.noVideo
		? null
		: track({ ...trackShared, handler: "vide", entry: videoEntry });
	const audioTrack = audio
		? track({
				...trackShared,
				handler: "soun",
				entry: audio,
				frameRate: 43.066,
			})
		: null;
	const tracks = (
		options.audioFirst ? [audioTrack, videoTrack] : [videoTrack, audioTrack]
	).filter((item): item is Uint8Array => item !== null);
	const mvex = options.fragmented
		? box(
				"mvex",
				...(options.fragmentDurationSeconds
					? [
							fullBox(
								"mehd",
								0,
								u32(Math.round(options.fragmentDurationSeconds * 1000)),
							),
						]
					: []),
				fullBox("trex", 0, u32(1), u32(1), zeros(12)),
			)
		: null;
	const udta = box("udta", box("meta", zeros(16)));
	const pad = options.moovPadBytes
		? [box("free", zeros(options.moovPadBytes - 8))]
		: [];
	const moov = box(
		"moov",
		udta,
		mvhd,
		...(mvex ? [mvex] : []),
		...tracks,
		...pad,
	);

	const mdatPayloadLength = MDAT_FILLER_BYTES + (options.extraBytes ?? 0);
	let mdatHeader: Uint8Array;
	if (options.mdatToEnd) {
		mdatHeader = concat(u32(0), fourcc("mdat"));
	} else if (options.largeMdatHeader) {
		mdatHeader = concat(u32(1), fourcc("mdat"), u64(16 + mdatPayloadLength));
	} else {
		mdatHeader = concat(u32(8 + mdatPayloadLength), fourcc("mdat"));
	}
	return { ftyp, mdatHeader, mdatPayloadLength, moov };
}

export function buildMp4(options: BuildMp4Options = {}): Uint8Array {
	const parts = buildMp4Parts(options);
	const mdat = concat(parts.mdatHeader, zeros(parts.mdatPayloadLength));
	if (options.mdatToEnd && !options.moovFirst) {
		throw new Error("mdatToEnd needs moovFirst");
	}
	return options.moovFirst
		? concat(parts.ftyp, parts.moov, mdat)
		: concat(parts.ftyp, mdat, parts.moov);
}

export type BuildWebmOptions = {
	docType?: string;
	durationSeconds?: number | null;
	timecodeScale?: number;
	durationBytes?: 4 | 8;
	width?: number;
	height?: number;
	videoCodec?: string;
	audio?: string | null;
	frameRate?: number;
	unknownSegmentSize?: boolean;
	noVideo?: boolean;
	voidBytes?: number;
};

function ebmlId(id: number): Uint8Array {
	const bytes: number[] = [];
	for (let value = id; value > 0; value = Math.floor(value / 256)) {
		bytes.unshift(value % 256);
	}
	return new Uint8Array(bytes);
}

function ebmlSize(size: number): Uint8Array {
	const out = new Uint8Array(8);
	out[0] = 0x01;
	let value = size;
	for (let i = 7; i >= 1; i--) {
		out[i] = value % 256;
		value = Math.floor(value / 256);
	}
	return out;
}

function element(id: number, ...payload: Uint8Array[]): Uint8Array {
	const body = concat(...payload);
	return concat(ebmlId(id), ebmlSize(body.length), body);
}

function ebmlUint(id: number, value: number): Uint8Array {
	const bytes: number[] = [];
	for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) {
		bytes.unshift(rest % 256);
	}
	return element(id, new Uint8Array(bytes.length ? bytes : [0]));
}

function ebmlFloat(id: number, value: number, bytes: 4 | 8): Uint8Array {
	const out = new Uint8Array(bytes);
	const view = new DataView(out.buffer);
	if (bytes === 4) {
		view.setFloat32(0, value);
	} else {
		view.setFloat64(0, value);
	}
	return element(id, out);
}

function ebmlString(id: number, value: string): Uint8Array {
	return element(id, new TextEncoder().encode(value));
}

export function buildWebm(options: BuildWebmOptions = {}): Uint8Array {
	const timecodeScale = options.timecodeScale ?? 1_000_000;
	const header = element(
		0x1a45dfa3,
		ebmlString(0x4282, options.docType ?? "webm"),
	);
	const durationSeconds =
		options.durationSeconds === undefined ? 10 : options.durationSeconds;
	const info = element(
		0x1549a966,
		ebmlUint(0x2ad7b1, timecodeScale),
		...(durationSeconds === null
			? []
			: [
					ebmlFloat(
						0x4489,
						(durationSeconds * 1e9) / timecodeScale,
						options.durationBytes ?? 8,
					),
				]),
	);
	const videoEntry = element(
		0xae,
		ebmlUint(0xd7, 1),
		ebmlUint(0x83, 1),
		ebmlString(0x86, options.videoCodec ?? "V_VP9"),
		ebmlUint(0x23e383, Math.round(1e9 / (options.frameRate ?? 30))),
		element(
			0xe0,
			ebmlUint(0xb0, options.width ?? 1280),
			ebmlUint(0xba, options.height ?? 720),
		),
	);
	const audioCodec = options.audio === undefined ? "A_OPUS" : options.audio;
	const audioEntry = audioCodec
		? element(
				0xae,
				ebmlUint(0xd7, 2),
				ebmlUint(0x83, 2),
				ebmlString(0x86, audioCodec),
			)
		: null;
	const tracks = element(
		0x1654ae6b,
		...(options.noVideo ? [] : [videoEntry]),
		...(audioEntry ? [audioEntry] : []),
	);
	const seekHead = element(
		0x114d9b74,
		element(0x4dbb, ebmlUint(0x53ab, 0x1549a966)),
	);
	const filler = element(0xec, zeros(options.voidBytes ?? 4));
	const cluster = element(
		0x1f43c3b3,
		ebmlUint(0xe7, 0),
		element(0xa3, zeros(32)),
	);
	const segmentBody = concat(seekHead, filler, info, tracks, cluster);
	const segment = options.unknownSegmentSize
		? concat(
				ebmlId(0x18538067),
				new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
				segmentBody,
			)
		: element(0x18538067, segmentBody);
	return concat(header, segment);
}
