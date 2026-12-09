import { z } from "zod";

export const FAKE_CALLBACK_PATH = "/connect/fake/callback";
/** The fake Buffer adapter signs in at the same Fake page and returns to its own callback. */
export const FAKE_BUFFER_CALLBACK_PATH = "/connect/buffer/callback";
export const FAKE_AUTHORIZE_PATH = "/__dev/fake-oauth/authorize";

/** What the sign-in page collects. */
export const FakeSignIn = z.object({
	handle: z
		.string()
		.trim()
		.regex(/^[A-Za-z0-9_.-]{1,30}$/),
	accounts: z.coerce.number().int().min(1).max(3),
	/** Tests and dev: the sign-in and every refresh then give a refresh token that ends this many days later. */
	refreshDays: z.coerce.number().int().min(1).max(365).optional(),
});
export type FakeSignIn = z.infer<typeof FakeSignIn>;

const CODE_PREFIX = "fake-code.";

function toBase64Url(text: string): string {
	return btoa(String.fromCharCode(...new TextEncoder().encode(text)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

function fromBase64Url(value: string): string {
	const padded = value.replaceAll("-", "+").replaceAll("_", "/");
	const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
	return new TextDecoder().decode(
		Uint8Array.from(binary, (c) => c.charCodeAt(0)),
	);
}

/** The authorization code the sign-in page hands back. It names the account; it grants nothing alone. */
export function makeFakeAuthorizationCode(signIn: FakeSignIn): string {
	return CODE_PREFIX + toBase64Url(JSON.stringify(signIn));
}

/** Null when the code is not one this server made. */
export function readFakeAuthorizationCode(code: string): FakeSignIn | null {
	if (!code.startsWith(CODE_PREFIX)) return null;
	try {
		const parsed = FakeSignIn.safeParse(
			JSON.parse(fromBase64Url(code.slice(CODE_PREFIX.length))),
		);
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

/**
 * The redirect target the sign-in page may use: the app's own origin and the Fake callback
 * path. Anything else is refused, so the page is not an open redirect.
 */
export function isAllowedFakeRedirect(
	redirectUri: string,
	appOrigin: string,
): boolean {
	try {
		const url = new URL(redirectUri);
		return (
			url.origin === new URL(appOrigin).origin &&
			(url.pathname === FAKE_CALLBACK_PATH ||
				url.pathname === FAKE_BUFFER_CALLBACK_PATH) &&
			url.search === "" &&
			url.hash === ""
		);
	} catch {
		return false;
	}
}
