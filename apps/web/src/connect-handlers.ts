import { UnauthenticatedError } from "@app/auth";
import {
	type CallbackResult,
	completeCallback,
	createKeyRing,
	type StartResult,
	startAuthorization,
} from "@app/connections";

import { WRONG_ACCOUNT_COOKIE } from "./wrong-account-cookie";

type ConnectEnv = Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string };

type Session = { userId: string; workspaceId: string };

export function keyRingFor(env: ConnectEnv) {
	return createKeyRing({
		current: env.TOKEN_ENCRYPTION_KEY,
		...(env.TOKEN_ENCRYPTION_KEY_PREVIOUS
			? { previous: env.TOKEN_ENCRYPTION_KEY_PREVIOUS }
			: {}),
	});
}

function redirect(location: string, extra?: Record<string, string>): Response {
	return new Response(null, {
		status: 302,
		headers: { location, "cache-control": "no-store", ...extra },
	});
}

/** The vendor `code` and `state` never go into the sign-in address: only a path without a query. */
function signInRedirect(path: string): Response {
	return redirect(`/sign-in?redirect=${encodeURIComponent(path)}`);
}

/**
 * A start request that names a `hint` (any of its values: the core reads the last one) picks the authorization server, so a cross-site link could
 * sign the victim in to the attacker's account. Such a request must come from this app's own page.
 */
function isSameOriginRequest(request: Request, env: ConnectEnv): boolean {
	const site = request.headers.get("sec-fetch-site");
	if (site !== null) return site === "same-origin";
	let own: string;
	try {
		own = new URL(env.BETTER_AUTH_URL).origin;
	} catch {
		return false;
	}
	const origin = request.headers.get("origin");
	const referer = request.headers.get("referer");
	const claimed = origin ?? referer;
	if (claimed === null) return false;
	try {
		return new URL(claimed).origin === own;
	} catch {
		return false;
	}
}

/** `GET /connect/<provider>/start`: a session, then the vendor sign-in, or `/channels` with a result code. */
export async function handleConnectStart(input: {
	env: ConnectEnv;
	request: Request;
	provider: string;
	requireSession: () => Promise<Session>;
}): Promise<Response> {
	const url = new URL(input.request.url);
	if (
		url.searchParams.getAll("hint").some((hint) => hint.trim() !== "") &&
		!isSameOriginRequest(input.request, input.env)
	) {
		return redirect(
			`/channels?result=failed&provider=${encodeURIComponent(input.provider)}`,
		);
	}
	let session: Session;
	try {
		session = await input.requireSession();
	} catch (error) {
		if (error instanceof UnauthenticatedError)
			return signInRedirect(`${url.pathname}${url.search}`);
		throw error;
	}
	const result: StartResult = await startAuthorization({
		env: input.env,
		keyRing: await keyRingFor(input.env),
		session,
		provider: input.provider,
		query: url.searchParams,
		requestId: crypto.randomUUID(),
	});
	return redirect(result.location);
}

/** `GET /connect/<provider>/callback`: always ends in a redirect to `/channels` with a result code. */
export async function handleConnectCallback(input: {
	env: ConnectEnv;
	request: Request;
	provider: string;
	requireSession: () => Promise<Session>;
}): Promise<Response> {
	const url = new URL(input.request.url);
	let session: Session;
	try {
		session = await input.requireSession();
	} catch (error) {
		if (error instanceof UnauthenticatedError)
			return signInRedirect("/channels");
		throw error;
	}
	const result: CallbackResult = await completeCallback({
		env: input.env,
		keyRing: await keyRingFor(input.env),
		session,
		provider: input.provider,
		params: url.searchParams,
		requestId: crypto.randomUUID(),
	});
	// The location carries no handle. The signed-in handle of a wrong-account reconnect goes in a cookie that the page reads once.
	const signedInAs = result.outcome.signedInAs;
	if (signedInAs) {
		return redirect(result.location, {
			"set-cookie": `${WRONG_ACCOUNT_COOKIE}=${encodeURIComponent(signedInAs)}; Path=/; Max-Age=120; HttpOnly; SameSite=Lax${url.protocol === "https:" ? "; Secure" : ""}`,
		});
	}
	return redirect(result.location);
}
