import {
	AuthMethodUnsatisfiableError,
	TokenInvalidError,
	TokenRefreshError,
	TokenRevokedError,
} from "@atproto/oauth-client";
import type {
	AdapterCtx,
	Cred,
	PublishCtx,
	PublishInput,
	PublishResult,
} from "../../contract/types";
import {
	classifyError,
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	type TypedError,
	UnknownOutcomeError,
} from "../../errors";
import { freshCredentialOf } from "../../publish-ctx";
import { detectFacets } from "./facets";
import { BlueskyPostOptions } from "./options";
import { createPostRecord, postRecordOf } from "./record";
import { type RecordingFetch, recordingFetch } from "./runtime";
import type { BlueskySecret } from "./secret";
import {
	assertFreshToken,
	didWebOf,
	getServiceToken,
	REFUSED,
} from "./service-auth";
import { clientForSecret } from "./session";
import { tidOf } from "./tid";
import { typedErrorOfFailure } from "./vendor-errors";
import {
	type BlobRef,
	getJobStatus,
	getUploadLimits,
	uploadVideo,
	VIDEO_SERVICE_DID,
} from "./video-service";

/** Seconds to wait before each processing poll: 5, 15, 30, then 60 until 30 minutes have passed. */
export function processingSchedule(): number[] {
	const waits = [5, 15, 30];
	let total = 50;
	while (total + 60 <= 30 * 60) {
		waits.push(60);
		total += 60;
	}
	return waits;
}

/**
 * A request to the token endpoint with a refresh token is refused. The library refreshes inside
 * `fetchHandler` when the PDS answers 401 `invalid_token`; the new single-use refresh token would live
 * only in memory and the stored one would be dead. Publish never refreshes: a rejected token means
 * the user signs in again.
 */
function refuseRefresh(ctx: AdapterCtx): AdapterCtx {
	return {
		...ctx,
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			if (
				request.method === "POST" &&
				new URL(request.url).hostname !== "video.bsky.app"
			) {
				const text = await request.clone().text();
				const grant =
					new URLSearchParams(text).get("grant_type") ??
					(() => {
						try {
							return (JSON.parse(text) as { grant_type?: unknown }).grant_type;
						} catch {
							return undefined;
						}
					})();
				if (grant === "refresh_token") {
					throw new ReconnectNeededError({
						message: "The Bluesky sign-in was rejected.",
					});
				}
			}
			return ctx.fetch(request);
		}) as typeof fetch,
	};
}

function mapPublishError(
	error: unknown,
	recorded: RecordingFetch,
	creates: boolean,
): TypedError {
	if (isTypedError(error)) return error;
	if (
		error instanceof AuthMethodUnsatisfiableError ||
		error instanceof TokenInvalidError ||
		error instanceof TokenRevokedError ||
		error instanceof TokenRefreshError
	) {
		return new ReconnectNeededError({
			message: "The saved Bluesky sign-in is no longer valid.",
		});
	}
	const failure = recorded.lastFailure();
	if (failure) {
		if (creates && failure.kind === "network") {
			return new UnknownOutcomeError({
				message: "Bluesky could not be reached, so the outcome is not known.",
			});
		}
		return typedErrorOfFailure(failure, REFUSED);
	}
	return classifyError(error, { creates });
}

type Call = {
	recorded: RecordingFetch;
	openSession: () => Promise<
		Awaited<
			ReturnType<
				Awaited<ReturnType<typeof clientForSecret>>["client"]["restore"]
			>
		>
	>;
};

/**
 * Runs one vendor step: every Bluesky call goes through one guarded fetch, and every failure leaves as a typed error.
 * `creates` is for a call that changes state (a lost answer is then `UnknownOutcome`); publish steps are reads.
 */
export async function vendorCall<T>(
	ctx: AdapterCtx,
	secret: BlueskySecret,
	fn: (call: Call) => Promise<T>,
	options: { creates?: boolean } = {},
): Promise<T> {
	const guarded = refuseRefresh(ctx);
	const recorded = recordingFetch(guarded);
	try {
		return await fn({
			recorded,
			openSession: async () => {
				assertFreshToken(secret, ctx.now().getTime());
				const { client } = await clientForSecret(guarded, secret, recorded);
				return client.restore(secret.did, false);
			},
		});
	} catch (error) {
		throw mapPublishError(error, recorded, options.creates ?? false);
	}
}

/**
 * Publishes one video post in steps: `limits`, `upload`, `processing <n>` (a sleep before each poll)
 * and `post`. A step that signs a request (`limits`, `upload`, `post`) reads the credential again inside
 * the step (`ctx.freshCredential`): the `cred` passed in does not change across the processing sleeps.
 * The refresh guard stays: the library never refreshes by itself. Every step is safe to run again (the post has a fixed record key), so every failure is
 * classified as a read. Step results are plain data and never hold a token.
 */
export async function publish(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<BlueskySecret>,
): Promise<PublishResult> {
	const options = BlueskyPostOptions.safeParse(input.options ?? {});
	if (!options.success) {
		throw new PermanentError({
			message: "The Bluesky post options are not valid.",
			userMessage: "The Bluesky post options are not valid.",
		});
	}
	const rkey = await tidOf(input.idempotencyKey);
	const { did } = cred.secret;
	const secretNow = async () => {
		try {
			return (await freshCredentialOf(ctx, cred)).secret;
		} catch (error) {
			throw classifyError(error, { creates: false });
		}
	};

	await ctx.step("limits", async () =>
		vendorCall(ctx, await secretNow(), async ({ recorded, openSession }) => {
			const session = await openSession();
			const token = await getServiceToken(session, {
				aud: VIDEO_SERVICE_DID,
				lxm: "app.bsky.video.getUploadLimits",
				nowMs: ctx.now().getTime(),
			});
			await getUploadLimits(recorded.fetch, {
				token,
				nowMs: ctx.now().getTime(),
			});
			return { ok: true };
		}),
	);

	const { jobId } = await ctx.step("upload", async () => {
		const secret = await secretNow();
		return vendorCall(ctx, secret, async ({ recorded, openSession }) => {
			const session = await openSession();
			const token = await getServiceToken(session, {
				aud: didWebOf(secret.serverUrl),
				lxm: "com.atproto.repo.uploadBlob",
				nowMs: ctx.now().getTime(),
			});
			const jobId = await uploadVideo(recorded.fetch, {
				token,
				did,
				name: `${rkey}.mp4`,
				video: input.video,
				nowMs: ctx.now().getTime(),
			});
			return { jobId };
		});
	});

	let blob: BlobRef | undefined;
	const waits = processingSchedule();
	for (let index = 0; index < waits.length && !blob; index++) {
		const number = index + 1;
		await ctx.sleep(`pause ${number}`, waits[index] ?? 60);
		const progress = await ctx.step(`processing ${number}`, () =>
			vendorCall(ctx, cred.secret, async ({ recorded }) =>
				getJobStatus(recorded.fetch, { jobId, nowMs: ctx.now().getTime() }),
			),
		);
		if (progress.done) blob = progress.blob;
	}
	if (!blob) {
		throw new PermanentError({
			message: "Bluesky did not finish processing the video in time.",
			userMessage:
				"Bluesky did not finish processing the video in 30 minutes. Try again later.",
		});
	}
	const finished = blob;

	return ctx.step("post", async () =>
		vendorCall(ctx, await secretNow(), async ({ openSession }) => {
			const session = await openSession();
			const uri = await createPostRecord(session, {
				did,
				rkey,
				nowMs: ctx.now().getTime(),
				record: postRecordOf({
					text: input.caption,
					facets: detectFacets(input.caption),
					createdAt: ctx.now().toISOString(),
					blob: finished,
					alt: options.data.altText,
					width: input.video.width,
					height: input.video.height,
				}),
			});
			return {
				externalPostId: uri,
				url: `https://bsky.app/profile/${did}/post/${rkey}`,
			};
		}),
	);
}
