import type { InternalStateData, Session } from "@atproto/oauth-client";
import type { AdapterCtx } from "../../contract/types";
import {
	createBlueskyClient,
	keyFromPrivateJwk,
	memoryStore,
	type RecordingFetch,
	recordingFetch,
} from "./runtime";
import type { BlueskySecret } from "./secret";

/**
 * A library client holding only the one stored session, in memory. Every vendor call goes through
 * `recordingFetch`. `sessions.captured()` returns the session the library wrote last.
 */
export async function clientForSecret(
	ctx: AdapterCtx,
	secret: BlueskySecret,
	recorded: RecordingFetch = recordingFetch(ctx),
) {
	const sessions = memoryStore<Session>([
		secret.did,
		{
			dpopKey: await keyFromPrivateJwk(secret.dpopJwk),
			authMethod: secret.authMethod,
			tokenSet: secret.tokenSet as Session["tokenSet"],
		},
	]);
	const { client } = await createBlueskyClient({
		env: ctx.env,
		fetch: recorded.fetch,
		stores: {
			stateStore: memoryStore<InternalStateData>().store,
			sessionStore: sessions.store,
		},
	});
	return { client, sessions, recorded };
}
