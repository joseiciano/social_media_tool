import { UnreadableVideoError } from "./errors";

export type ByteReader = {
	size: number;
	read(offset: number, length: number): Promise<Uint8Array>;
};

export class MediaObjectMissingError extends Error {
	constructor() {
		super("The media object does not exist.");
		this.name = "MediaObjectMissingError";
	}
}

export function bufferReader(bytes: Uint8Array): ByteReader {
	return {
		size: bytes.length,
		async read(offset, length) {
			if (length <= 0 || offset >= bytes.length) {
				return new Uint8Array(0);
			}
			return bytes.slice(offset, Math.min(bytes.length, offset + length));
		},
	};
}

export async function r2Reader(
	bucket: R2Bucket,
	key: string,
): Promise<ByteReader> {
	const head = await bucket.head(key);
	if (!head) {
		throw new MediaObjectMissingError();
	}
	const size = head.size;
	return {
		size,
		async read(offset, length) {
			if (length <= 0 || offset >= size) {
				return new Uint8Array(0);
			}
			const clipped = Math.min(length, size - offset);
			const object = await bucket.get(key, {
				range: { offset, length: clipped },
			});
			if (!object) {
				throw new MediaObjectMissingError();
			}
			return new Uint8Array(await object.arrayBuffer());
		},
	};
}

export async function readExact(
	reader: ByteReader,
	offset: number,
	length: number,
): Promise<Uint8Array> {
	if (
		!Number.isSafeInteger(offset) ||
		!Number.isSafeInteger(length) ||
		offset < 0 ||
		length < 0 ||
		offset + length > reader.size
	) {
		throw new UnreadableVideoError(
			"not_a_video",
			"read past the end of the file",
		);
	}
	const bytes = await reader.read(offset, length);
	if (bytes.length !== length) {
		throw new UnreadableVideoError("not_a_video", "file is truncated");
	}
	return bytes;
}
