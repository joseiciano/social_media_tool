import { z } from "zod";
import type { AdapterCtx, Cred } from "../../contract/types";
import { RetryableError, UnknownOutcomeError } from "../../errors";
import { googleFetch, REVOKE_URL, typedErrorOfResponse } from "./google";
import type { YoutubeSecret } from "./secret";

const ErrorReason = z.object({ error: z.string() });

/**
 * Removes the tool's access at Google by revoking the refresh token (that removes every grant of it).
 * A `400 invalid_token` means it is already gone: done. A network failure is `UnknownOutcomeError`.
 */
export async function revoke(
	ctx: AdapterCtx,
	cred: Cred<YoutubeSecret>,
): Promise<void> {
	let response: Response;
	try {
		response = await googleFetch(ctx, REVOKE_URL, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ token: cred.secret.refreshToken }),
		});
	} catch (error) {
		if (error instanceof RetryableError) {
			throw new UnknownOutcomeError({
				message: "Google could not be reached to remove the access.",
			});
		}
		throw error;
	}
	if (response.ok) {
		await response.body?.cancel();
		return;
	}
	if (response.status === 400) {
		const reason = ErrorReason.safeParse(
			await response
				.clone()
				.json()
				.catch(() => null),
		);
		if (reason.success && reason.data.error === "invalid_token") {
			await response.body?.cancel();
			return;
		}
	}
	throw await typedErrorOfResponse(response, { connecting: false });
}
