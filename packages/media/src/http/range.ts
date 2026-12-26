import { MediaObjectMissingError } from "../probe/byte-reader";

export type ByteRange = { start: number; end: number };

export type RangeRequest =
	| { kind: "full" }
	| { kind: "partial"; range: ByteRange }
	| { kind: "unsatisfiable" };

const SINGLE_RANGE = /^bytes=([0-9]*)-([0-9]*)$/;
const MAX_DIGITS = 15;

/**
 * Read a `Range` header against a file of `size` bytes. One range only (`a-b`, `a-` or `-n`).
 * A missing, malformed, multi-range or reversed header asks for the whole file; a range that
 * starts past the end, or a zero-length suffix, is unsatisfiable.
 */
export function parseRange(header: string | null, size: number): RangeRequest {
	if (header === null) return { kind: "full" };
	const match = SINGLE_RANGE.exec(header.trim());
	if (!match) return { kind: "full" };
	const first = match[1] ?? "";
	const last = match[2] ?? "";
	if (first.length > MAX_DIGITS || last.length > MAX_DIGITS) {
		return { kind: "full" };
	}
	if (first === "" && last === "") return { kind: "full" };
	if (first === "") {
		const suffix = Number(last);
		if (suffix === 0 || size === 0) return { kind: "unsatisfiable" };
		return {
			kind: "partial",
			range: { start: Math.max(0, size - suffix), end: size - 1 },
		};
	}
	const start = Number(first);
	if (last !== "" && Number(last) < start) return { kind: "full" };
	if (start >= size) return { kind: "unsatisfiable" };
	const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
	return { kind: "partial", range: { start, end } };
}

export type RangeSource = {
	bucket: R2Bucket;
	key: string;
	contentType: string;
	/** Added to every response, for example `Cache-Control`. */
	headers?: Record<string, string>;
};

/**
 * Answer a `GET` or `HEAD` for one R2 object with `200`, `206` or `416`. Bytes are read with a
 * ranged `get` and streamed, so memory stays flat. Throws `MediaObjectMissingError` when the
 * object does not exist.
 */
export async function serveRange(
	request: Request,
	source: RangeSource,
): Promise<Response> {
	const head = await source.bucket.head(source.key);
	if (!head) throw new MediaObjectMissingError();
	const size = head.size;
	const base = new Headers(source.headers);
	base.set("accept-ranges", "bytes");
	base.set("x-content-type-options", "nosniff");
	base.set("content-type", source.contentType);
	base.set("etag", head.httpEtag);
	const isHead = request.method === "HEAD";

	const requested = parseRange(request.headers.get("range"), size);
	if (requested.kind === "unsatisfiable") {
		base.set("content-range", `bytes */${size}`);
		return new Response(null, { status: 416, headers: base });
	}
	if (requested.kind === "full") {
		base.set("content-length", String(size));
		if (isHead || size === 0) {
			return new Response(null, { status: 200, headers: base });
		}
		const object = await source.bucket.get(source.key);
		if (!object) throw new MediaObjectMissingError();
		return new Response(object.body, { status: 200, headers: base });
	}
	const { start, end } = requested.range;
	const length = end - start + 1;
	base.set("content-range", `bytes ${start}-${end}/${size}`);
	base.set("content-length", String(length));
	if (isHead) return new Response(null, { status: 206, headers: base });
	const object = await source.bucket.get(source.key, {
		range: { offset: start, length },
	});
	if (!object) throw new MediaObjectMissingError();
	return new Response(object.body, { status: 206, headers: base });
}
