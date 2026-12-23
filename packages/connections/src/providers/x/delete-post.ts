import type { AdapterCtx, Cred } from "../../contract/types";
import { PermanentError } from "../../errors";
import { TWEETS_URL } from "./publish";
import type { XSecret } from "./secret";
import { bearerAuthorization, callXIgnoringBody } from "./x-api";

/**
 * Deletes one post of the signed-in account. A create-class call: a lost answer is `UnknownOutcomeError`. X prices
 * it at $0 (spec Open Question 5), so there is no `cost`. A post that is already gone (404) counts as deleted.
 */
export async function deletePost(
	ctx: AdapterCtx,
	cred: Cred<XSecret>,
	externalPostId: string,
): Promise<void> {
	if (!externalPostId) {
		throw new PermanentError({
			message: "A post id is needed to delete a post.",
			userMessage: "This post cannot be deleted.",
		});
	}
	await callXIgnoringBody(
		ctx,
		{
			url: `${TWEETS_URL}/${encodeURIComponent(externalPostId)}`,
			method: "DELETE",
			headers: { authorization: bearerAuthorization(cred.secret.accessToken) },
			creates: true,
		},
		async (response) => response.status === 404,
	);
}
