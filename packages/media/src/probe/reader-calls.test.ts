import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type ByteReader, bufferReader, r2Reader } from "./byte-reader";
import { probeVideo } from "./probe-video";
import { buildMp4, buildMp4Parts, buildWebm } from "./test-builders";

const GIB = 1024 * 1024 * 1024;

describe("reads over a large file", () => {
	it("probes a 1 GiB MP4 with moov last in at most 8 reads and never reads inside mdat", async () => {
		const parts = buildMp4Parts({ extraBytes: GIB });
		const mdatStart = parts.ftyp.length;
		const mdatEnd =
			mdatStart + parts.mdatHeader.length + parts.mdatPayloadLength;
		const size = mdatEnd + parts.moov.length;
		const reads: { offset: number; length: number }[] = [];
		const reader: ByteReader = {
			size,
			async read(offset, length) {
				reads.push({ offset, length });
				const out = new Uint8Array(Math.min(length, size - offset));
				const place = (bytes: Uint8Array, at: number) => {
					const from = Math.max(offset, at);
					const to = Math.min(offset + out.length, at + bytes.length);
					if (from < to) {
						out.set(bytes.subarray(from - at, to - at), from - offset);
					}
				};
				place(parts.ftyp, 0);
				place(parts.mdatHeader, mdatStart);
				place(parts.moov, mdatEnd);
				return out;
			},
		};
		const result = await probeVideo(reader);
		expect(result).toMatchObject({
			container: "mp4",
			width: 1920,
			height: 1080,
			durationSeconds: 10,
		});
		expect(size).toBeGreaterThan(GIB);
		expect(reads.length).toBeLessThanOrEqual(8);
		for (const { offset, length } of reads) {
			const isMdatHeaderRead = offset === mdatStart && length <= 16;
			expect(
				isMdatHeaderRead || offset + length <= mdatStart || offset >= mdatEnd,
			).toBe(true);
		}
	});
});

describe("r2Reader", () => {
	it("gives the same result as an in-memory reader", async () => {
		for (const [key, bytes] of [
			["probe/a.mp4", buildMp4()],
			["probe/b.webm", buildWebm()],
		] as const) {
			await env.MEDIA.put(key, bytes);
			const fromR2 = await probeVideo(await r2Reader(env.MEDIA, key));
			expect(fromR2).toEqual(await probeVideo(bufferReader(bytes)));
		}
	});

	it("reads a range and cuts it at the end of the object", async () => {
		await env.MEDIA.put("probe/range.bin", new Uint8Array([1, 2, 3, 4, 5]));
		const reader = await r2Reader(env.MEDIA, "probe/range.bin");
		expect(reader.size).toBe(5);
		expect([...(await reader.read(1, 3))]).toEqual([2, 3, 4]);
		expect([...(await reader.read(3, 99))]).toEqual([4, 5]);
		expect((await reader.read(5, 1)).length).toBe(0);
	});

	it("throws when the object does not exist", async () => {
		await expect(r2Reader(env.MEDIA, "probe/missing")).rejects.toThrow(
			"does not exist",
		);
	});
});
