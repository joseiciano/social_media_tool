/** The id the fake gives every video it creates. */
export const FAKE_VIDEO_ID = "fakeVideo_01-x";
const SESSION_ID = "fake-session-0001";
const UPLOAD_PATH = "/upload/youtube/v3/videos";

export type FakeUploadFailure = Response | Error;

export type FakeUploadOptions = {
	/** The access token the fake accepts. Default: any. */
	token?: string;
	/** Answers for the three kinds of call; a thrown `Error` is a network failure. Return `undefined` to let the fake answer. */
	fail?: {
		start?: () => FakeUploadFailure | undefined;
		status?: () => FakeUploadFailure | undefined;
		part?: () => FakeUploadFailure | undefined;
	};
	/** The `Location` the session answer carries. Default: a Google upload address. */
	location?: string;
};

export type FakeUploadCall = {
	kind: "start" | "status" | "part";
	url: string;
	authorization: string | null;
	contentRange: string | null;
	contentLength: string | null;
};

export type FakeUploadServer = {
	fetch: typeof fetch;
	calls: FakeUploadCall[];
	/** The parsed body and query of each `start upload`. */
	inserts: { query: URLSearchParams; headers: Headers; body: unknown }[];
	/** Bytes the server holds for the session. */
	received(): number;
	/** The sum of the bytes it holds, to compare with `patternChecksum`. */
	checksum(): number;
	/** How many videos it created. */
	videos(): number;
};

/**
 * A fake of the YouTube resumable upload: opens a session on `videos.insert`, answers the status
 * query with a `Range`, takes parts in order (counting and summing their bytes as they stream in, never
 * holding the body) and returns the video resource on the last one. No live call.
 */
export function createFakeUploadServer(
	options: FakeUploadOptions = {},
): FakeUploadServer {
	const calls: FakeUploadCall[] = [];
	const inserts: FakeUploadServer["inserts"] = [];
	let total = 0;
	let held = 0;
	let sum = 0;
	let created = 0;

	const deny = (status: number) => Response.json({ error: {} }, { status });

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const authorization = request.headers.get("authorization");
		if (url.pathname !== UPLOAD_PATH) return deny(404);
		if (options.token && authorization !== `Bearer ${options.token}`) {
			return deny(401);
		}
		const range = request.headers.get("content-range");
		const record = (kind: FakeUploadCall["kind"]) =>
			calls.push({
				kind,
				url: request.url,
				authorization,
				contentRange: range,
				contentLength: request.headers.get("content-length"),
			});

		if (request.method === "POST") {
			record("start");
			const failure = options.fail?.start?.();
			if (failure instanceof Error) throw failure;
			if (failure) return failure;
			inserts.push({
				query: url.searchParams,
				headers: request.headers,
				body: await request.json(),
			});
			total = Number(request.headers.get("x-upload-content-length"));
			held = 0;
			sum = 0;
			return new Response(null, {
				status: 200,
				headers: {
					location:
						options.location ??
						`https://www.googleapis.com${UPLOAD_PATH}?uploadType=resumable&upload_id=${SESSION_ID}`,
				},
			});
		}

		if (request.method !== "PUT") return deny(405);
		if (url.searchParams.get("upload_id") !== SESSION_ID) return deny(404);

		const progress = () =>
			new Response(null, {
				status: 308,
				headers: held > 0 ? { range: `bytes=0-${held - 1}` } : {},
			});
		const finished = () => {
			created = 1;
			return Response.json({ id: FAKE_VIDEO_ID, kind: "youtube#video" });
		};

		if (range === `bytes */${total}`) {
			record("status");
			const failure = options.fail?.status?.();
			if (failure instanceof Error) throw failure;
			if (failure) return failure;
			return held === total && total > 0 ? finished() : progress();
		}

		record("part");
		const failure = options.fail?.part?.();
		if (failure instanceof Error) throw failure;
		if (failure) return failure;
		const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? "");
		if (!match) return deny(400);
		const first = Number(match[1]);
		const last = Number(match[2]);
		if (first !== held || Number(match[3]) !== total) return deny(400);
		const reader = request.body?.getReader();
		let count = 0;
		let partSum = 0;
		for (;;) {
			const chunk = await reader?.read();
			if (!chunk || chunk.done) break;
			for (const byte of chunk.value) partSum += byte;
			count += chunk.value.byteLength;
		}
		if (count !== last - first + 1) return deny(400);
		held += count;
		sum += partSum;
		return held === total ? finished() : progress();
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		inserts,
		received: () => held,
		checksum: () => sum,
		videos: () => created,
	};
}
