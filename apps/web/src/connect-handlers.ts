import { UnauthenticatedError } from "@app/auth";
import {
	type CallbackResult,
	completeCallback,
	createKeyRing,
	type StartResult,
	startAuthorization,
} from "@app/connections";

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

function redirect(location: string): Response {
	return new Response(null, {
		status: 302,
		headers: { location, "cache-control": "no-store" },
	});
}

/** The vendor `code` and `state` never go into the sign-in address: only a path without a query. */
function signInRedirect(path: string): Response {
	return redirect(`/sign-in?redirect=${encodeURIComponent(path)}`);
}

/** `GET /connect/<provider>/start`: a session, then the vendor sign-in, or `/channels` with a result code. */
export async function handleConnectStart(input: {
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
	return redirect(result.location);
}
