import { APIError, createAuthMiddleware } from "better-auth/api";

export const SIGN_UP_BLOCKED_CODE = "SIGN_UP_COUNTRY_BLOCKED";
export const SIGN_UP_BLOCKED_MESSAGE =
	"Social Media Tool is not available in your country yet.";
const SIGN_UP_PATH = "/sign-up/email";

export type SignUpBlock = {
	/** Upper-case ISO 3166-1 alpha-2 codes. */
	countries: readonly string[];
	message: string;
	/** Called once for each refused sign-up. Never gets the email. */
	onRefused?: ((info: { country: string }) => void) | undefined;
};

/**
 * Better Auth `hooks.before` middleware: refuse sign-up from a blocked country with 403.
 * Only `/sign-up/email` is checked. A request with no `request.cf.country` (tests, server-side
 * `auth.api` calls, local dev) is allowed.
 */
export function createSignUpBlockHook(block: SignUpBlock) {
	const countries = new Set(block.countries.map((code) => code.toUpperCase()));
	return createAuthMiddleware(async (ctx) => {
		if (ctx.path !== SIGN_UP_PATH) return;
		const country = readCountry(ctx.request);
		if (!country || !countries.has(country)) return;
		block.onRefused?.({ country });
		throw APIError.from("FORBIDDEN", {
			code: SIGN_UP_BLOCKED_CODE,
			message: block.message,
		});
	});
}

function readCountry(request: Request | undefined): string | undefined {
	const cf = (request as { cf?: { country?: unknown } } | undefined)?.cf;
	const country = cf?.country;
	return typeof country === "string" && country.length > 0
		? country.toUpperCase()
		: undefined;
}
