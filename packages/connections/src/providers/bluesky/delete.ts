import type { AdapterCtx, Cred } from "../../contract/types";
import { PermanentError } from "../../errors";
import { vendorCall } from "./publish";
import { POST_COLLECTION } from "./record";
import type { BlueskySecret } from "./secret";
import { REFUSED } from "./service-auth";
import { typedErrorOfResponse } from "./vendor-errors";

const RKEY_PATTERN = /^[A-Za-z0-9._:~-]{1,512}$/;

function notOurPost(): PermanentError {
	return new PermanentError({
		message: "This is not a Bluesky post of the connected account.",
		userMessage: "This is not a Bluesky post of the connected account.",
	});
}

/** The record key of a stored post id: the last part of its `at://` URI (a bare key is taken as it is). */
export function rkeyOfPostId(externalPostId: string, did: string): string {
	let rkey = externalPostId;
	if (externalPostId.startsWith("at://")) {
		const [repo, collection, key, ...rest] = externalPostId
			.slice("at://".length)
			.split("/");
		if (repo !== did || collection !== POST_COLLECTION || rest.length > 0) {
			throw notOurPost();
		}
		rkey = key ?? "";
	}
	if (!RKEY_PATTERN.test(rkey) || rkey === "." || rkey === "..") {
		throw notOurPost();
	}
	return rkey;
}

async function isMissingRecord(response: Response): Promise<boolean> {
	if (response.status === 404) return true;
	if (response.status !== 400) return false;
	const body = (await response.json().catch(() => undefined)) as
		| { error?: unknown }
		| undefined;
	return body?.error === "RecordNotFound";
}

/**
 * Deletes the post with `com.atproto.repo.deleteRecord`. A record that is already gone counts as
 * deleted. The call changes state, so a lost answer is `UnknownOutcome`; running it again is safe.
 */
export async function deletePost(
	ctx: AdapterCtx,
	cred: Cred<BlueskySecret>,
	externalPostId: string,
): Promise<void> {
	const { secret } = cred;
	const rkey = rkeyOfPostId(externalPostId, secret.did);
	await vendorCall(
		ctx,
		secret,
		async ({ openSession }) => {
			const session = await openSession();
			const response = await session.fetchHandler(
				"/xrpc/com.atproto.repo.deleteRecord",
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						repo: secret.did,
						collection: POST_COLLECTION,
						rkey,
					}),
				},
			);
			if (response.ok) {
				await response.body?.cancel();
				return;
			}
			if (await isMissingRecord(response)) return;
			throw typedErrorOfResponse(response, ctx.now().getTime(), REFUSED);
		},
		{ creates: true },
	);
}
