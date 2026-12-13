import { type ByteReader, readExact } from "./byte-reader";
import { UnreadableVideoError } from "./errors";
import { probeMp4 } from "./mp4";
import type { VideoProbe } from "./types";
import { probeWebm } from "./webm";

const EBML_MAGIC = [0x1a, 0x45, 0xdf, 0xa3];

export async function probeVideo(reader: ByteReader): Promise<VideoProbe> {
	if (reader.size < 8) {
		throw new UnreadableVideoError("not_a_video", "file is too small");
	}
	const head = await readExact(reader, 0, Math.min(16, reader.size));
	if (EBML_MAGIC.every((byte, index) => head[index] === byte)) {
		return probeWebm(reader);
	}
	return probeMp4(reader, head);
}
