import type { InternalStateData, Session } from "@atproto/oauth-client";
import { z } from "zod";
import type {
	AccountCandidate,
	AdapterCtx,
	Cred,
	NewCredential,
	PlatformId,
} from "../../contract/types";
import { PermanentError, RetryableError } from "../../errors";
import { redirectUriOf } from "./client-metadata";
import {
	createBlueskyClient,
	keyFromPrivateJwk,
	memoryStore,
	recordingFetch,
} from "./runtime";
import { AuthMethod, BlueskySecret, DpopJwk } from "./secret";
import {
	mapAuthError,
	mapSessionError,
	SIGN_IN_FAILED,
	typedErrorOfResponse,
} from "./vendor-errors";

const DEFAULT_SERVER = "https://bsky.social";
const APPVIEW_PROXY = "did:web:api.bsky.app#bsky_appview";
/** A token this close to its end needs a refresh first; the library would refresh it in memory and lose the new single-use token. */
const MIN_TOKEN_LIFE_MS = 30_000;

const HANDLE =
	/^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const DID = /^did:(plc|web):[a-zA-Z0-9._:%-]{0,199}[a-zA-Z0-9_:%-]$/;

/** What the sign-in starts from: a handle or DID the user typed, or the bsky.social entryway when nothing was typed. A URL is never accepted. */
export function loginInputOf(hint: string | undefined): string {
	const typed = (hint ?? "").trim().replace(/^@/, "");
	if (typed === "") return DEFAULT_SERVER;
	if (typed.length <= 253 && (HANDLE.test(typed) || DID.test(typed))) {
		return typed;
	}
	throw new PermanentError({
		message: "The Bluesky handle is not valid.",
		userMessage:
			"That does not look like a Bluesky handle. Use a handle such as you.bsky.social.",
	});
}

/** What `beginAuthorization` returns as `pending`: the library's state entry as JSON. */
const Pending = z.object({
	state: z.string().min(1),
	iss: z.string().min(1),
	dpopJwk: DpopJwk,
	authMethod: AuthMethod,
	verifier: z.string().min(1),
});

function misconfigured(): PermanentError {
	return new PermanentError({
		message: "Bluesky is not set up on this server.",
		userMessage: "Bluesky is not set up on this server.",
	});
}

export async function beginAuthorization(
	ctx: AdapterCtx,
	input: { hint?: string },
): Promise<{ url: string; state: string; pending: unknown }> {
	const login = loginInputOf(input.hint);
	const recorded = recordingFetch(ctx);
	const states = memoryStore<InternalStateData>();
	const sessions = memoryStore<Session>();
	let client: Awaited<ReturnType<typeof createBlueskyClient>>["client"];
	try {
		({ client } = await createBlueskyClient({
			env: ctx.env,
			fetch: recorded.fetch,
			stores: { stateStore: states.store, sessionStore: sessions.store },
		}));
	} catch {
		throw misconfigured();
	}
	try {
		const url = await client.authorize(login, {
			redirect_uri: redirectUriOf(
				ctx.env.BETTER_AUTH_URL,
			) as `https://${string}`,
		});
		const entry = states.captured();
		const dpopJwk = entry?.[1].dpopKey.privateJwk;
		if (!entry || !dpopJwk) throw new Error("No state was stored.");
		const [state, data] = entry;
		return {
			url: url.toString(),
			state,
			pending: Pending.parse({
				state,
				iss: data.iss,
				dpopJwk,
				authMethod: data.authMethod,
				verifier: data.verifier,
			}),
		};
	} catch (error) {
		throw mapAuthError(error, recorded.lastFailure());
	}
}

export async function completeAuthorization(
	ctx: AdapterCtx,
	input: { params: URLSearchParams; pending: unknown },
): Promise<{ credential: NewCredential<BlueskySecret> }> {
	const refused = input.params.get("error");
	if (refused) {
		throw new PermanentError({
			message: "The Bluesky sign-in was not allowed.",
			userMessage:
				refused === "access_denied"
					? "The sign-in on Bluesky was not allowed."
					: SIGN_IN_FAILED,
		});
	}
	const pending = Pending.safeParse(input.pending);
	if (!pending.success) {
		throw new PermanentError({
			message: "The Bluesky sign-in has no saved start.",
			userMessage: "The Bluesky sign-in expired. Try connecting again.",
		});
	}
	const recorded = recordingFetch(ctx);
	const sessions = memoryStore<Session>();
	let result: Awaited<ReturnType<typeof runCallback>>;
	try {
		result = await runCallback(
			ctx,
			recorded.fetch,
			pending.data,
			sessions,
			input,
		);
	} catch (error) {
		throw mapAuthError(error, recorded.lastFailure());
	}
	const stored = sessions.captured()?.[1];
	if (!stored) throw mapAuthError(new Error("No session."), undefined);
	const dpopJwk = stored.dpopKey.privateJwk;
	const { tokenSet } = stored;
	const secret = BlueskySecret.safeParse({
		did: tokenSet.sub,
		serverUrl: tokenSet.aud,
		dpopJwk,
		authMethod: stored.authMethod,
		tokenSet,
	});
	if (!secret.success || result.sub !== tokenSet.sub) {
		throw mapAuthError(new Error("Bad session."), undefined);
	}
	return {
		credential: {
			externalAccountId: tokenSet.sub,
			secret: secret.data,
			accessExpiresAt: tokenSet.expires_at
				? new Date(tokenSet.expires_at)
				: null,
			refreshExpiresAt: null,
			scopes: tokenSet.scope.split(" ").filter(Boolean),
		},
	};
}

async function runCallback(
	ctx: AdapterCtx,
	fetch: Parameters<typeof createBlueskyClient>[0]["fetch"],
	pending: z.infer<typeof Pending>,
	sessions: ReturnType<typeof memoryStore<Session>>,
	input: { params: URLSearchParams },
): Promise<{ sub: string }> {
	const dpopKey = await keyFromPrivateJwk(pending.dpopJwk);
	const states = memoryStore<InternalStateData>([
		pending.state,
		{
			iss: pending.iss,
			dpopKey,
			authMethod: pending.authMethod,
			verifier: pending.verifier,
		},
	]);
	const { client } = await createBlueskyClient({
		env: ctx.env,
		fetch,
		stores: { stateStore: states.store, sessionStore: sessions.store },
	});
	const { session } = await client.callback(input.params, {
		redirect_uri: redirectUriOf(ctx.env.BETTER_AUTH_URL) as `https://${string}`,
	});
	return { sub: session.sub };
}

const Profile = z.object({
	did: z.string().min(1),
	handle: z.string().min(1),
	displayName: z.string().optional(),
});

export async function listAccounts(
	ctx: AdapterCtx,
	cred: Cred<BlueskySecret>,
	_platform: PlatformId,
): Promise<AccountCandidate[]> {
	const { secret } = cred;
	const expiresAt = secret.tokenSet.expires_at
		? new Date(secret.tokenSet.expires_at).getTime()
		: null;
	if (
		expiresAt !== null &&
		expiresAt - ctx.now().getTime() < MIN_TOKEN_LIFE_MS
	) {
		throw new RetryableError({
			message: "The Bluesky sign-in needs a refresh first.",
		});
	}
	const recorded = recordingFetch(ctx);
	try {
		const dpopKey = await keyFromPrivateJwk(secret.dpopJwk);
		const sessions = memoryStore<Session>([
			secret.did,
			{
				dpopKey,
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
		const session = await client.restore(secret.did, false);
		const response = await session.fetchHandler(
			`/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(secret.did)}`,
			{ headers: { "atproto-proxy": APPVIEW_PROXY } },
		);
		if (!response.ok) {
			await response.body?.cancel();
			throw typedErrorOfResponse(response, ctx.now().getTime());
		}
		const profile = Profile.safeParse(await response.json());
		if (!profile.success || profile.data.did !== secret.did) {
			throw new PermanentError({
				message: "Bluesky returned a profile we could not read.",
				userMessage: "Bluesky returned a profile we could not read.",
			});
		}
		return [
			{
				platform: "bluesky",
				externalAccountId: profile.data.did,
				vendorChannelId: profile.data.did,
				handle: `@${profile.data.handle}`,
				displayName: profile.data.displayName?.trim() || profile.data.handle,
			},
		];
	} catch (error) {
		throw mapSessionError(error, recorded.lastFailure());
	}
}
