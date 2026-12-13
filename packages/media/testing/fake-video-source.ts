import type { VideoSource } from "@app/connections";
import { resolveRange } from "../src/source/video-source";

export const FAKE_PUBLIC_URL = "https://media.test/fake-video";

/** A `VideoSource` over bytes in memory, with the same range rules and errors as the real one. */
export function createFakeVideoSource(input: {
	bytes: Uint8Array;
	contentType: string;
	durationSeconds: number;
	width: number;
	height: number;
}): VideoSource {
	const { bytes } = input;
	return {
		sizeBytes: bytes.length,
		contentType: input.contentType,
		durationSeconds: input.durationSeconds,
		width: input.width,
		height: input.height,
		async read(range) {
			const slice = range
				? (() => {
						const r = resolveRange(bytes.length, range);
						return bytes.subarray(r.offset, r.offset + r.length);
					})()
				: bytes;
			return new Blob([slice as BlobPart]).stream();
		},
		async publicUrl() {
			return FAKE_PUBLIC_URL;
		},
	};
}
