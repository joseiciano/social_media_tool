const FALLBACK = "/";

/**
 * Return `value` when it is a same-origin path, else "/".
 * Safe means: starts with "/", not "//" or "/\", and resolves to `origin`.
 * A `/connect/` path that carries a non-blank `hint` is never safe: after sign-in the app would start a
 * vendor sign-in at a server chosen by whoever built the link.
 */
export function safeRedirect(value: unknown, origin: string): string {
	if (typeof value !== "string") return FALLBACK;
	if (!value.startsWith("/")) return FALLBACK;
	if (value.startsWith("//") || value.startsWith("/\\")) return FALLBACK;
	try {
		const url = new URL(value, origin);
		if (url.origin !== origin) return FALLBACK;
		let path = url.pathname;
		try {
			path = decodeURIComponent(path);
		} catch {
			return FALLBACK;
		}
		if (
			/^\/+connect(\/|$)/i.test(path) &&
			url.searchParams.getAll("hint").some((hint) => hint.trim() !== "")
		) {
			return FALLBACK;
		}
	} catch {
		return FALLBACK;
	}
	return value;
}
