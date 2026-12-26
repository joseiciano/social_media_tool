/** The id the fake gives every video it creates. */
export const FAKE_VIDEO_ID = "fakeVideo_01-x";
const SESSION_PREFIX = "fake-session-";
const sessionName = (number: number) =>
	`${SESSION_PREFIX}${String(number).padStart(4, "0")}`;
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
	/**
	 * Called with the number of each part request (1-based, across sessions). Return a byte count to
	 * keep only that many bytes of the part and then drop the connection (a network error).
	 */
	dropPart?: (partRequest: number) => number | undefined;
	/** Called with each part request number. Return true to store the part and then lose the response. */
	loseResponse?: (partRequest: number) => boolean;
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
	/** Forgets the current session: every later call on it answers `404`. */
	expireSession(): void;
	/** How many sessions `start upload` opened. */
	sessions(): number;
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
	let sessionNumber = 0;
	let expired = false;
	let finishedSession = false;
	let partRequests = 0;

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
			sessionNumber += 1;
			expired = false;
			finishedSession = false;
			return new Response(null, {
				status: 200,
				headers: {
					location:
						options.location ??
						`https://www.googleapis.com${UPLOAD_PATH}?uploadType=resumable&upload_id=${sessionName(sessionNumber)}`,
				},
			});
		}

		if (request.method !== "PUT") return deny(405);
		if (
			expired ||
			url.searchParams.get("upload_id") !== sessionName(sessionNumber)
		) {
			return deny(404);
		}

		const progress = () =>
			new Response(null, {
				status: 308,
				headers: held > 0 ? { range: `bytes=0-${held - 1}` } : {},
			});
		const finished = () => {
			if (!finishedSession) created += 1;
			finishedSession = true;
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
		partRequests += 1;
		const failure = options.fail?.part?.();
		if (failure instanceof Error) throw failure;
		if (failure) return failure;
		const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? "");
		if (!match) return deny(400);
		const first = Number(match[1]);
		const last = Number(match[2]);
		if (first !== held || Number(match[3]) !== total) return deny(400);
		const keep = options.dropPart?.(partRequests);
		const reader = request.body?.getReader();
		let count = 0;
		let partSum = 0;
		let kept = 0;
		let keptSum = 0;
		for (;;) {
			const chunk = await reader?.read();
			if (!chunk || chunk.done) break;
			for (const byte of chunk.value) {
				partSum += byte;
				if (keep !== undefined && kept < keep) {
					kept += 1;
					keptSum += byte;
				}
			}
			count += chunk.value.byteLength;
		}
		if (keep !== undefined) {
			held += kept;
			sum += keptSum;
			throw new TypeError("Network connection lost");
		}
		if (count !== last - first + 1) return deny(400);
		held += count;
		sum += partSum;
		const answer = held === total ? finished() : progress();
		if (options.loseResponse?.(partRequests)) {
			throw new TypeError("Network connection lost");
		}
		return answer;
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		inserts,
		received: () => held,
		checksum: () => sum,
		videos: () => created,
		expireSession: () => {
			expired = true;
		},
		sessions: () => sessionNumber,
	};
}
