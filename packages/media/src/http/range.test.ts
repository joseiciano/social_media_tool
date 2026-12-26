import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MediaObjectMissingError } from "../probe/byte-reader";
import { parseRange, serveRange } from "./range";

describe("parseRange", () => {
	const partial = (start: number, end: number) => ({
		kind: "partial",
		range: { start, end },
	});

	it("reads a closed, open-ended and suffix range", () => {
		expect(parseRange("bytes=0-99", 1000)).toEqual(partial(0, 99));
		expect(parseRange("bytes=900-", 1000)).toEqual(partial(900, 999));
		expect(parseRange("bytes=-100", 1000)).toEqual(partial(900, 999));
	});

	it("clips a range that runs past the end and a suffix longer than the file", () => {
		expect(parseRange("bytes=990-5000", 1000)).toEqual(partial(990, 999));
		expect(parseRange("bytes=-5000", 1000)).toEqual(partial(0, 999));
	});

	it("marks a range that starts at or past the end, or a zero suffix, unsatisfiable", () => {
		expect(parseRange("bytes=1000-", 1000)).toEqual({ kind: "unsatisfiable" });
		expect(parseRange("bytes=2000-3000", 1000)).toEqual({
			kind: "unsatisfiable",
		});
		expect(parseRange("bytes=-0", 1000)).toEqual({ kind: "unsatisfiable" });
		expect(parseRange("bytes=0-", 0)).toEqual({ kind: "unsatisfiable" });
	});

	it("serves the whole file for a missing, multiple, reversed or malformed range", () => {
		for (const header of [
			null,
			"bytes=0-1,5-9",
			"bytes=9-2",
			"bytes=-",
			"bytes=abc-",
			"items=0-5",
			"0-5",
			"bytes=99999999999999999999-",
		]) {
			const result = parseRange(header, 1000);
			expect(result.kind, String(header)).toBe("full");
		}
	});
});

const BYTES = Uint8Array.from({ length: 300 }, (_, i) => i % 251);

async function put(): Promise<string> {
	const key = `test-range/${crypto.randomUUID()}`;
	await env.MEDIA.put(key, BYTES);
	return key;
}

function ask(key: string, range?: string, method = "GET") {
	return serveRange(
		new Request("http://localhost/x", {
			method,
			headers: range ? { range } : {},
		}),
		{
			bucket: env.MEDIA,
			key,
			contentType: "video/mp4",
			headers: { "cache-control": "private, no-store" },
		},
	);
}

async function bytesOf(response: Response) {
	return new Uint8Array(await response.arrayBuffer());
}

describe("serveRange", () => {
	it("answers 200 with all bytes and the safety headers", async () => {
		const response = await ask(await put());
		expect(response.status).toBe(200);
		expect(response.headers.get("content-length")).toBe("300");
		expect(response.headers.get("accept-ranges")).toBe("bytes");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("content-type")).toBe("video/mp4");
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await bytesOf(response)).toEqual(BYTES);
	});

	it("answers 206 with Content-Range for each range form", async () => {
		const key = await put();
		const cases: [string, number, number][] = [
			["bytes=0-99", 0, 99],
			["bytes=100-199", 100, 199],
			["bytes=-50", 250, 299],
			["bytes=250-", 250, 299],
			["bytes=290-9999", 290, 299],
		];
		for (const [header, start, end] of cases) {
			const response = await ask(key, header);
			expect(response.status, header).toBe(206);
			expect(response.headers.get("content-range")).toBe(
				`bytes ${start}-${end}/300`,
			);
			expect(response.headers.get("content-length")).toBe(
				String(end - start + 1),
			);
			expect(await bytesOf(response)).toEqual(BYTES.slice(start, end + 1));
		}
	});

	it("answers 416 with the size when the range starts past the end", async () => {
		const response = await ask(await put(), "bytes=300-");
		expect(response.status).toBe(416);
		expect(response.headers.get("content-range")).toBe("bytes */300");
		expect((await bytesOf(response)).length).toBe(0);
	});

	it("answers a whole-file 200 for several ranges", async () => {
		const response = await ask(await put(), "bytes=0-1,5-9");
		expect(response.status).toBe(200);
		expect((await bytesOf(response)).length).toBe(300);
	});

	it("answers HEAD with the headers and no body", async () => {
		const key = await put();
		const full = await ask(key, undefined, "HEAD");
		expect(full.status).toBe(200);
		expect(full.headers.get("content-length")).toBe("300");
		expect((await bytesOf(full)).length).toBe(0);
		const part = await ask(key, "bytes=10-19", "HEAD");
		expect(part.status).toBe(206);
		expect(part.headers.get("content-range")).toBe("bytes 10-19/300");
		expect((await bytesOf(part)).length).toBe(0);
	});

	it("throws when the object is missing", async () => {
		await expect(ask("test-range/missing")).rejects.toBeInstanceOf(
			MediaObjectMissingError,
		);
	});
});
