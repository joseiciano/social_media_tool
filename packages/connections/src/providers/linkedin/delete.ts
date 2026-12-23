import type { AdapterCtx, ChannelRef, Cred } from "../../contract/types";
import { RetryableError, UnknownOutcomeError } from "../../errors";
import { linkedinFetch, REST_URL, typedErrorOfResponse } from "./http";
import { notAPost } from "./post";
import type { LinkedinSecret } from "./secret";
import { restHeaders } from "./version";

/**
 * `DELETE /rest/posts/<urn>` with the URN encoded. `204` and `404` both mean the post is gone. The call
 * changes state, so a lost answer is `UnknownOutcomeError`; running it again is safe.
 */
export async function deletePost(
	ctx: AdapterCtx,
	cred: Cred<LinkedinSecret>,
	_channel: ChannelRef,
	externalPostId: string,
): Promise<void> {
	if (externalPostId.trim() === "") throw notAPost();
	let response: Response;
	try {
		response = await linkedinFetch(
			ctx,
			`${REST_URL}/posts/${encodeURIComponent(externalPostId)}`,
			{ method: "DELETE", headers: restHeaders(cred.secret.accessToken) },
		);
	} catch (error) {
		if (error instanceof RetryableError) {
			throw new UnknownOutcomeError(
				{
					message:
						"LinkedIn could not be reached, so the outcome is not known.",
				},
				{ cause: error },
			);
		}
		throw error;
	}
	await response.body?.cancel();
	if (response.status === 204 || response.status === 404) return;
	if (response.ok) return;
	throw typedErrorOfResponse(response, { connecting: false, now: ctx.now() });
}
