/**
 * A scripted Bluesky video service (`video.bsky.app`) for tests. It counts the bytes of an upload
 * as they stream in, never holding the body, and checks the service token the PDS issued. Nothing
 * here touches the network. `createFakePds` mounts it, so one `fetch` plays both vendors.
 */

export type FakeVideoOptions = {
	/** `getUploadLimits` answers `canUpload` with this. Default true. */
	canUpload?: boolean;
	/** The message sent with `canUpload: false`. */
	limitsMessage?: string;
	/** The state of each `getJobStatus` poll in turn; the last one repeats. Default: completed at once. */
	states?: readonly ("pending" | "completed" | "failed" | "unknown")[];
	/** The message of a failed job. */
	failMessage?: string;
	/** `uploadVideo` answers 409 `already_exists` with the job id instead of 200. */
	alreadyExists?: boolean;
};

export type ServiceClaims = { iss: string; aud: string; lxm: string };

export type FakeUpload = {
	did: string | null;
	name: string | null;
	contentType: string | null;
	contentLength: string | null;
	bytes: number;
	claims: ServiceClaims | undefined;
};

export type FakeVideoService = {
	handle(request: Request, url: URL): Promise<Response | undefined>;
	uploads: FakeUpload[];
	/** Every `getJobStatus` poll, by job id. */
	polls: string[];
};

async function countBytes(request: Request): Promise<number> {
	const reader = request.body?.getReader();
	if (!reader) return 0;
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return total;
		total += value.byteLength;
	}
}

export function createFakeVideoService(
	options: FakeVideoOptions,
	verify: (token: string) => ServiceClaims | undefined,
): FakeVideoService {
	const uploads: FakeUpload[] = [];
	const polls: string[] = [];
	const sizes = new Map<string, number>();
	const states = options.states ?? ["completed"];
	let jobCounter = 0;

	const claimsOf = (request: Request): ServiceClaims | undefined => {
		const header = request.headers.get("authorization") ?? "";
		return header.startsWith("Bearer ")
			? verify(header.slice("Bearer ".length))
			: undefined;
	};
	const unauthorized = () =>
		Response.json({ error: "AuthMissing" }, { status: 401 });

	return {
		uploads,
		polls,
		async handle(request, url) {
			if (url.origin !== "https://video.bsky.app") return undefined;
			const name = url.pathname.replace("/xrpc/", "");
			if (name === "app.bsky.video.getUploadLimits") {
				const claims = claimsOf(request);
				if (
					claims?.aud !== "did:web:video.bsky.app" ||
					claims.lxm !== "app.bsky.video.getUploadLimits"
				) {
					return unauthorized();
				}
				const canUpload = options.canUpload ?? true;
				return Response.json({
					canUpload,
					remainingDailyVideos: 25,
					remainingDailyBytes: 10_000_000_000,
					...(canUpload
						? {}
						: {
								message: options.limitsMessage ?? "Your email is not verified.",
								error: "unverified_email",
							}),
				});
			}
			if (name === "app.bsky.video.uploadVideo") {
				const claims = claimsOf(request);
				const upload: FakeUpload = {
					did: url.searchParams.get("did"),
					name: url.searchParams.get("name"),
					contentType: request.headers.get("content-type"),
					contentLength: request.headers.get("content-length"),
					bytes: await countBytes(request),
					claims,
				};
				uploads.push(upload);
				if (
					claims?.lxm !== "com.atproto.repo.uploadBlob" ||
					claims.iss !== upload.did ||
					!claims.aud.startsWith("did:web:")
				) {
					return unauthorized();
				}
				if (upload.contentLength !== String(upload.bytes)) {
					return Response.json({ error: "bad_length" }, { status: 400 });
				}
				jobCounter += 1;
				const jobId = `job-${jobCounter}`;
				sizes.set(jobId, upload.bytes);
				return Response.json(
					{
						jobId,
						did: upload.did,
						state: "JOB_STATE_CREATED",
						...(options.alreadyExists ? { error: "already_exists" } : {}),
					},
					{ status: options.alreadyExists ? 409 : 200 },
				);
			}
			if (name === "app.bsky.video.getJobStatus") {
				const jobId = url.searchParams.get("jobId") ?? "";
				if (!sizes.has(jobId)) {
					return Response.json({ error: "JobNotFound" }, { status: 400 });
				}
				polls.push(jobId);
				const state =
					states[Math.min(polls.length - 1, states.length - 1)] ?? "completed";
				return Response.json({
					jobStatus: {
						jobId,
						did: "did:plc:adaadaadaadaadaadaadaada",
						state:
							state === "completed"
								? "JOB_STATE_COMPLETED"
								: state === "failed"
									? "JOB_STATE_FAILED"
									: state === "unknown"
										? "JOB_STATE_SOMETHING_NEW"
										: "JOB_STATE_PROCESSING",
						...(state === "completed"
							? {
									blob: {
										$type: "blob",
										ref: { $link: `bafkreifake${jobId.replace("-", "")}` },
										mimeType: "video/mp4",
										size: sizes.get(jobId),
									},
								}
							: {}),
						...(state === "failed"
							? {
									error: "transcode_failed",
									message:
										options.failMessage ?? "The video could not be read.",
								}
							: {}),
					},
				});
			}
			return Response.json({ error: "MethodNotImplemented" }, { status: 501 });
		},
	};
}
