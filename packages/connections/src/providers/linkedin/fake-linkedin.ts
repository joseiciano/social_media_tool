import { z } from "zod";
import { AUTH_URL, REST_URL, TOKEN_URL, USERINFO_URL } from "./http";

export type FakeMember = { sub: string; name: string };

export const FAKE_MEMBER_1: FakeMember = {
	sub: "fake-member-0001",
	name: "First Member",
};
export const FAKE_MEMBER_2: FakeMember = {
	sub: "fake-member-0002",
	name: "Second Member",
};

export const FAKE_CLIENT_ID = "fake-linkedin-client-id";
export const FAKE_CLIENT_SECRET = "fake-linkedin-client-secret";
export const GRANTED_SCOPES = "openid,profile,w_member_social";
export const FAKE_EXPIRES_IN = 5_183_999;

export const FAKE_VIDEO_URN = "urn:li:video:fakeVideo01";
export const FAKE_POST_URN = "urn:li:share:7000000000000000001";
export const FAKE_UPLOAD_TOKEN = "fake-upload-token-secret";
export const FAKE_PART_BYTES = 4 * 1024 * 1024;
const UPLOAD_HOST = "https://www.linkedin.com";

export type FakeVideoStatus = "PROCESSING" | "AVAILABLE" | "PROCESSING_FAILED";

/** A failure the fake answers with; an `Error` is a network failure. */
export type FakeFailure = Response | Error;

export type FakeVideoOptions = {
	/** Bytes of each instructed part. Default 4 MiB. */
	partBytes?: number;
	/** The answers to `GET /rest/videos/<urn>`, in order; the last one repeats. Default: `AVAILABLE`. */
	statuses?: FakeVideoStatus[];
	/** The `processingFailureReason` of a `PROCESSING_FAILED` answer. */
	failureReason?: string;
	/** Answers `initializeUpload`; return `undefined` to let the fake answer. */
	init?: () => FakeFailure | undefined;
	/** Answers a part PUT (1-based part number, 1-based attempt of that part). */
	part?: (part: number, attempt: number) => FakeFailure | undefined;
	finalize?: () => FakeFailure | undefined;
	status?: () => FakeFailure | undefined;
	/** The upload URL of a part (default: `www.linkedin.com/dms-uploads/...`). */
	uploadUrl?: (part: number) => string;
	/** Leaves the `ETag` header out of every part answer. */
	noEtag?: boolean;
};

export type FakePostOptions = {
	/** Answers `POST /rest/posts`; return `undefined` to let the fake create the post. */
	create?: () => FakeFailure | undefined;
	/** Creates the post but answers `201` without `x-restli-id`. */
	noId?: boolean;
	/** Creates the post, then loses the answer (a network failure). */
	lostAnswer?: boolean;
	/** Answers `DELETE /rest/posts/<urn>`; return `undefined` for `204`. */
	remove?: () => FakeFailure | undefined;
};

export type FakeLinkedinOptions = {
	video?: FakeVideoOptions;
	post?: FakePostOptions;
	/** Authorization code -> the member who signed in. */
	codes?: Record<string, FakeMember>;
	/** The `scope` the token response names. Default: all three; `null` leaves it out. */
	scope?: string | null;
	/** The member of any access token the fake did not issue (a stored credential of a test). */
	otherTokens?: FakeMember;
	/** Answer the token call with this status and error. */
	tokenFailure?: { status: number; error?: string };
	/** Answer the userinfo call with this status. */
	userinfoFailure?: { status: number; headers?: Record<string, string> };
	/** Answer the userinfo call with a redirect. */
	userinfoRedirect?: boolean;
	/** The `name` the userinfo answer carries (default: the member's name); `null` leaves it out. */
	userinfoName?: string | null;
};

export type FakeLinkedinCall = {
	url: string;
	method: string;
	authorization: string | null;
	redirect: RequestRedirect;
	body: URLSearchParams | null;
	/** The parsed JSON body of a call that sent one. */
	json: unknown;
	headers: Headers;
};

export type FakeUpload = {
	part: number;
	bytes: number;
	checksum: number;
	contentLength: string | null;
	authorization: string | null;
};

export type FakeLinkedin = {
	fetch: typeof fetch;
	calls: FakeLinkedinCall[];
	/** Every part PUT that stored its bytes, in order of arrival. */
	uploads: FakeUpload[];
	/** The parsed bodies of `finalizeUpload`. */
	finalizations: unknown[];
	/** The parsed bodies of every post the fake created. */
	posts: unknown[];
	/** The decoded URNs of every `DELETE /rest/posts/<urn>` that came in. */
	deletions: string[];
	/** How many `GET /rest/videos/<urn>` calls came in. */
	statusCalls(): number;
	/** The code LinkedIn would put on the callback after `member` signed in. */
	approve(member: FakeMember): URLSearchParams;
	/** The `state` of an authorization URL. */
	stateOf(url: string): string;
};

/** A fake LinkedIn: the token endpoint and `userinfo`. No live call. */
export function createFakeLinkedin(
	options: FakeLinkedinOptions = {},
): FakeLinkedin {
	const codes = new Map<string, FakeMember>(
		Object.entries(options.codes ?? {}),
	);
	const tokens = new Map<string, FakeMember>();
	const calls: FakeLinkedinCall[] = [];
	const uploads: FakeUpload[] = [];
	const finalizations: unknown[] = [];
	const posts: unknown[] = [];
	const deletions: string[] = [];
	const attempts = new Map<number, number>();
	const video = options.video ?? {};
	const partBytes = video.partBytes ?? FAKE_PART_BYTES;
	let instructed: { first: number; last: number }[] = [];
	let statusCount = 0;
	let counter = 0;
	const etagOf = (part: number) => `"fake-etag-${part}"`;
	const fail = (failure: FakeFailure | undefined) => {
		if (failure instanceof Error) throw failure;
		return failure;
	};

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const contentType = request.headers.get("content-type") ?? "";
		const body =
			request.method === "POST" && contentType.includes("urlencoded")
				? new URLSearchParams(await request.clone().text())
				: null;
		const json: unknown =
			request.method === "POST" && contentType.includes("json")
				? await request.clone().json()
				: null;
		calls.push({
			url: request.url,
			method: request.method,
			authorization: request.headers.get("authorization"),
			redirect: request.redirect,
			body,
			json,
			headers: request.headers,
		});
		const where = url.origin + url.pathname;
		if (where === TOKEN_URL) {
			if (options.tokenFailure) {
				return Response.json(
					{ error: options.tokenFailure.error ?? "invalid_request" },
					{ status: options.tokenFailure.status },
				);
			}
			const code = body?.get("code") ?? "";
			const member = codes.get(code);
			if (
				body?.get("grant_type") !== "authorization_code" ||
				body.get("client_id") !== FAKE_CLIENT_ID ||
				body.get("client_secret") !== FAKE_CLIENT_SECRET ||
				!member
			) {
				return Response.json({ error: "invalid_request" }, { status: 400 });
			}
			codes.delete(code);
			counter += 1;
			const accessToken = `fake-access-token-${counter}`;
			tokens.set(accessToken, member);
			const scope =
				options.scope === undefined ? GRANTED_SCOPES : options.scope;
			return Response.json({
				access_token: accessToken,
				expires_in: FAKE_EXPIRES_IN,
				...(scope === null ? {} : { scope }),
			});
		}
		if (where === USERINFO_URL) {
			if (options.userinfoRedirect) {
				return new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				});
			}
			if (options.userinfoFailure) {
				return new Response(null, {
					status: options.userinfoFailure.status,
					headers: options.userinfoFailure.headers ?? {},
				});
			}
			const member =
				tokens.get(
					(request.headers.get("authorization") ?? "").replace(/^Bearer /, ""),
				) ?? options.otherTokens;
			if (!member) return Response.json({}, { status: 401 });
			const name =
				options.userinfoName === undefined ? member.name : options.userinfoName;
			return Response.json({
				sub: member.sub,
				...(name === null ? {} : { name }),
			});
		}
		if (where === `${REST_URL}/videos` && request.method === "POST") {
			if (request.headers.get("linkedin-version") === null) {
				return Response.json({}, { status: 400 });
			}
			const member = tokens.get(
				(request.headers.get("authorization") ?? "").replace(/^Bearer /, ""),
			);
			if (!member && !options.otherTokens)
				return Response.json({}, { status: 401 });
			const action = url.searchParams.get("action");
			if (action === "initializeUpload") {
				const failure = fail(video.init?.());
				if (failure) return failure;
				const size = Number(
					(json as { initializeUploadRequest?: { fileSizeBytes?: number } })
						?.initializeUploadRequest?.fileSizeBytes,
				);
				instructed = [];
				for (let first = 0; first < size; first += partBytes) {
					instructed.push({
						first,
						last: Math.min(first + partBytes, size) - 1,
					});
				}
				return Response.json({
					value: {
						uploadUrlsExpireAt: 1_800_000_000_000,
						video: FAKE_VIDEO_URN,
						uploadToken: FAKE_UPLOAD_TOKEN,
						uploadInstructions: instructed.map((part, index) => ({
							uploadUrl:
								video.uploadUrl?.(index + 1) ??
								`${UPLOAD_HOST}/dms-uploads/fake-video-01/${index + 1}?sig=secret-signature`,
							firstByte: part.first,
							lastByte: part.last,
						})),
					},
				});
			}
			if (action === "finalizeUpload") {
				const failure = fail(video.finalize?.());
				if (failure) return failure;
				finalizations.push(json);
				const request = (
					json as {
						finalizeUploadRequest?: {
							video?: string;
							uploadToken?: string;
							uploadedPartIds?: string[];
						};
					}
				)?.finalizeUploadRequest;
				const expected = instructed.map((_, index) => etagOf(index + 1));
				if (
					request?.video !== FAKE_VIDEO_URN ||
					request.uploadToken !== FAKE_UPLOAD_TOKEN ||
					JSON.stringify(request.uploadedPartIds) !== JSON.stringify(expected)
				) {
					return Response.json({}, { status: 400 });
				}
				return new Response(null, { status: 200 });
			}
			return new Response("not found", { status: 404 });
		}
		if (
			url.origin === UPLOAD_HOST &&
			url.pathname.startsWith("/dms-uploads/") &&
			request.method === "PUT"
		) {
			const part = Number(url.pathname.split("/").pop());
			const attempt = (attempts.get(part) ?? 0) + 1;
			attempts.set(part, attempt);
			const failure = fail(video.part?.(part, attempt));
			if (failure) return failure;
			const range = instructed[part - 1];
			if (!range) return new Response(null, { status: 404 });
			let count = 0;
			let checksum = 0;
			const reader = request.body?.getReader();
			for (;;) {
				const chunk = await reader?.read();
				if (!chunk || chunk.done) break;
				for (const byte of chunk.value) checksum += byte;
				count += chunk.value.byteLength;
			}
			if (count !== range.last - range.first + 1) {
				return new Response(null, { status: 400 });
			}
			uploads.push({
				part,
				bytes: count,
				checksum,
				contentLength: request.headers.get("content-length"),
				authorization: request.headers.get("authorization"),
			});
			return new Response(null, {
				status: 201,
				headers: video.noEtag ? {} : { etag: etagOf(part) },
			});
		}
		if (where === `${REST_URL}/posts` && request.method === "POST") {
			if (request.headers.get("linkedin-version") === null) {
				return Response.json({}, { status: 400 });
			}
			const failure = fail(options.post?.create?.());
			if (failure) return failure;
			posts.push(json);
			if (options.post?.lostAnswer) throw new TypeError("connection lost");
			return new Response(null, {
				status: 201,
				headers: options.post?.noId ? {} : { "x-restli-id": FAKE_POST_URN },
			});
		}
		if (
			url.pathname.startsWith("/rest/posts/") &&
			request.method === "DELETE"
		) {
			if (request.headers.get("linkedin-version") === null) {
				return Response.json({}, { status: 400 });
			}
			const failure = fail(options.post?.remove?.());
			if (failure) return failure;
			deletions.push(
				decodeURIComponent(url.pathname.slice("/rest/posts/".length)),
			);
			return new Response(null, { status: 204 });
		}
		if (
			where === `${REST_URL}/videos/${encodeURIComponent(FAKE_VIDEO_URN)}` ||
			decodeURIComponent(url.pathname) === `/rest/videos/${FAKE_VIDEO_URN}`
		) {
			const failure = fail(video.status?.());
			if (failure) return failure;
			const statuses = video.statuses ?? ["AVAILABLE"];
			const status =
				statuses[Math.min(statusCount, statuses.length - 1)] ?? "AVAILABLE";
			statusCount += 1;
			return Response.json({
				status,
				...(status === "PROCESSING_FAILED" && video.failureReason
					? { processingFailureReason: video.failureReason }
					: {}),
			});
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		uploads,
		finalizations,
		posts,
		deletions,
		statusCalls: () => statusCount,
		approve(member) {
			counter += 1;
			const code = `fake-code-${counter}`;
			codes.set(code, member);
			return new URLSearchParams({ code });
		},
		stateOf(url) {
			if (!url.startsWith(AUTH_URL)) throw new Error("Not a LinkedIn URL.");
			return z.string().parse(new URL(url).searchParams.get("state"));
		},
	};
}
