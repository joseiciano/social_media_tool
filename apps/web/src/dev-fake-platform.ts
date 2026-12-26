import { UnauthenticatedError } from "@app/auth";
import {
	FakeSignIn,
	FaultsInput,
	isAllowedFakeRedirect,
	listFakeCalls,
	makeFakeAuthorizationCode,
	setFakeFaults,
	withChannelCredential,
} from "@app/connections";
import { z } from "zod";
import { keyRingFor } from "./connect-handlers";

export type FakePlatformEnv = Pick<
	Env,
	"DEV_ROUTES" | "BETTER_AUTH_URL" | "HEARTBEAT_KV"
>;

const notFound = () => new Response(null, { status: 404 });
const badRequest = (error: string) => Response.json({ error }, { status: 400 });

const AuthorizeRequest = z.object({
	redirect_uri: z.string().max(2048),
	state: z.string().min(1).max(512),
});

/** The fake Buffer adapter signs in here too: its "accounts" are Buffer organizations. */
const AccountsLabel = z
	.object({ provider: z.literal("buffer") })
	.transform(() => "Number of Buffer organizations");

const CredentialId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function page(
	redirectUri: string,
	state: string,
	accountsLabel: string,
): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fake platform sign-in</title>
<style>
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { margin: 0; padding: 24px 16px; }
main { max-width: 24rem; margin: 0 auto; }
label { display: block; margin-top: 16px; font-weight: 600; }
input { display: block; box-sizing: border-box; width: 100%; margin-top: 4px; padding: 8px; font: inherit; }
.actions { display: flex; gap: 8px; margin-top: 24px; }
button { padding: 8px 16px; font: inherit; cursor: pointer; }
</style>
</head>
<body>
<main>
<h1>Fake platform sign-in</h1>
<p>Development only. No real account is used.</p>
<form method="post">
<input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
<input type="hidden" name="state" value="${escapeHtml(state)}">
<label for="handle">Handle</label>
<input id="handle" name="handle" value="fake-user" required maxlength="30" pattern="[A-Za-z0-9_.\\-]{1,30}" autocomplete="off">
<label for="accounts">${escapeHtml(accountsLabel)}</label>
<input id="accounts" name="accounts" type="number" value="1" min="1" max="3" required>
<p>A handle that starts with "limited" makes the last account unavailable.</p>
<div class="actions">
<button type="submit" name="decision" value="allow">Allow</button>
<button type="submit" name="decision" value="deny" formnovalidate>Deny</button>
</div>
</form>
</main>
</body>
</html>`;
}

/** The Fake sign-in page. It refuses a redirect uri that is not the app's own Fake callback. */
export function handleFakeAuthorizeGet(
	env: FakePlatformEnv,
	url: URL,
): Response {
	if (env.DEV_ROUTES !== "1") return notFound();
	const parsed = AuthorizeRequest.safeParse(
		Object.fromEntries(url.searchParams),
	);
	if (
		!parsed.success ||
		!isAllowedFakeRedirect(parsed.data.redirect_uri, env.BETTER_AUTH_URL)
	) {
		return badRequest("invalid_request");
	}
	const accountsLabel =
		AccountsLabel.safeParse({ provider: url.searchParams.get("provider") })
			.data ?? "Number of accounts";
	return new Response(
		page(parsed.data.redirect_uri, parsed.data.state, accountsLabel),
		{
			headers: {
				"content-type": "text/html; charset=utf-8",
				"cache-control": "no-store",
				"content-security-policy":
					"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
			},
		},
	);
}

/** "Allow" or "Deny": redirects to the callback with a `code` or `error=access_denied`, and the `state`. */
export async function handleFakeAuthorizePost(
	env: FakePlatformEnv,
	request: Request,
): Promise<Response> {
	if (env.DEV_ROUTES !== "1") return notFound();
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return badRequest("invalid_body");
	}
	const parsed = AuthorizeRequest.safeParse({
		redirect_uri: form.get("redirect_uri"),
		state: form.get("state"),
	});
	if (
		!parsed.success ||
		!isAllowedFakeRedirect(parsed.data.redirect_uri, env.BETTER_AUTH_URL)
	) {
		return badRequest("invalid_request");
	}
	const target = new URL(parsed.data.redirect_uri);
	if (form.get("decision") === "deny") {
		target.searchParams.set("error", "access_denied");
	} else {
		// `refreshDays` is not on the page: the verify drive posts it to give the refresh token an end.
		const refreshDays = form.get("refreshDays");
		const signIn = FakeSignIn.safeParse({
			handle: form.get("handle"),
			accounts: form.get("accounts"),
			...(refreshDays ? { refreshDays } : {}),
		});
		if (!signIn.success) return badRequest("invalid_sign_in");
		target.searchParams.set("code", makeFakeAuthorizationCode(signIn.data));
	}
	target.searchParams.set("state", parsed.data.state);
	return new Response(null, {
		status: 303,
		headers: { location: target.toString(), "cache-control": "no-store" },
	});
}

/** `POST /__dev/fake-platform/faults`: sets the next result of `refresh`, `publish`, `revoke` or `metrics`. */
export async function handleFakeFaults(
	env: FakePlatformEnv,
	request: Request,
): Promise<Response> {
	if (env.DEV_ROUTES !== "1") return notFound();
	let body: unknown;
	try {
		body = JSON.parse(await request.text());
	} catch {
		return badRequest("invalid_body");
	}
	const parsed = FaultsInput.safeParse(body);
	if (!parsed.success) return badRequest("invalid_body");
	await setFakeFaults(env, parsed.data);
	return Response.json({ set: parsed.data });
}

/** `GET /__dev/fake-platform/calls`: the calls the Fake vendor received, optionally for one credential. */
export async function handleFakeCalls(
	env: FakePlatformEnv,
	url: URL,
): Promise<Response> {
	if (env.DEV_ROUTES !== "1") return notFound();
	const raw = url.searchParams.get("credentialId");
	const credentialId = raw === null ? undefined : CredentialId.safeParse(raw);
	if (credentialId && !credentialId.success) {
		return badRequest("invalid_credential_id");
	}
	const calls = await listFakeCalls(env, credentialId?.data);
	return Response.json({ calls });
}

const UseRequest = z.strictObject({ channelId: z.uuid() });

/**
 * `POST /__dev/fake-platform/use`: one token use on a channel of the session's workspace. The body
 * is `{ channelId }`. The answer is `{ outcome: "ok" }` or `{ outcome: <error class name> }`, never a token.
 */
export async function handleFakeUse(input: {
	env: FakePlatformEnv &
		Pick<Env, "TOKEN_ENCRYPTION_KEY"> & {
			TOKEN_ENCRYPTION_KEY_PREVIOUS?: string;
		};
	request: Request;
	requireSession: () => Promise<{ workspaceId: string }>;
}): Promise<Response> {
	const { env, request } = input;
	if (env.DEV_ROUTES !== "1") return notFound();
	let session: { workspaceId: string };
	try {
		session = await input.requireSession();
	} catch (error) {
		if (error instanceof UnauthenticatedError) {
			return Response.json({ error: "unauthenticated" }, { status: 401 });
		}
		throw error;
	}
	let body: unknown;
	try {
		body = JSON.parse(await request.text());
	} catch {
		return badRequest("invalid_body");
	}
	const parsed = UseRequest.safeParse(body);
	if (!parsed.success) return badRequest("invalid_body");
	try {
		await withChannelCredential(
			{
				env: env as Env,
				keyRing: await keyRingFor(env as Env),
				requestId: crypto.randomUUID(),
			},
			parsed.data.channelId,
			session.workspaceId,
			(adapter, cred, channel, ctx) =>
				adapter.listAccounts(ctx, cred, channel.platform),
		);
	} catch (error) {
		const outcome = error instanceof Error ? error.name : "Error";
		return Response.json({ outcome });
	}
	return Response.json({ outcome: "ok" });
}
