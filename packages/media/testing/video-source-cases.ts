import { expect } from "vitest";
import { VideoRangeError } from "../src/source/errors";
import type { VideoBytes } from "../src/source/video-source";

export async function collect(
	stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The range semantics every `VideoSource` must have, run against the real source and the fake. */
export async function checkVideoSourceRanges(
	source: VideoBytes,
	bytes: Uint8Array,
): Promise<void> {
	const size = bytes.length;
	expect(source.sizeBytes).toBe(size);
	expect(await collect(await source.read())).toEqual(bytes);
	expect(await collect(await source.read({ offset: 0, length: 1 }))).toEqual(
		bytes.subarray(0, 1),
	);
	const mib16 = 16 * 1024 * 1024;
	expect(
		await collect(await source.read({ offset: mib16 - 10, length: 20 })),
	).toEqual(bytes.subarray(mib16 - 10, mib16 + 10));
	expect(
		await collect(await source.read({ offset: size - 1, length: 1 })),
	).toEqual(bytes.subarray(size - 1));
	expect(
		await collect(await source.read({ offset: size - 100, length: 5000 })),
	).toEqual(bytes.subarray(size - 100));
	const joined: Uint8Array[] = [];
	const part = 8 * 1024 * 1024;
	for (let offset = 0; offset < size; offset += part) {
		joined.push(await collect(await source.read({ offset, length: part })));
	}
	const total = joined.reduce((n, p) => n + p.length, 0);
	expect(total).toBe(size);
	const all = new Uint8Array(total);
	let at = 0;
	for (const p of joined) {
		all.set(p, at);
		at += p.length;
	}
	expect(all).toEqual(bytes);
	for (const offset of [size, size + 1]) {
		await expect(source.read({ offset, length: 1 })).rejects.toBeInstanceOf(
			VideoRangeError,
		);
	}
	await expect(source.read({ offset: 0, length: 0 })).rejects.toBeInstanceOf(
		VideoRangeError,
	);
	await expect(source.read({ offset: -1, length: 1 })).rejects.toBeInstanceOf(
		VideoRangeError,
	);
}
