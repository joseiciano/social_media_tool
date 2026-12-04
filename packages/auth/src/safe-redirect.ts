const FALLBACK = "/";

/**
 * Return `value` when it is a same-origin path, else "/".
 * Safe means: starts with "/", not "//" or "/\", and resolves to `origin`.
 */
export function safeRedirect(value: unknown, origin: string): string {
	if (typeof value !== "string") return FALLBACK;
	if (!value.startsWith("/")) return FALLBACK;
	if (value.startsWith("//") || value.startsWith("/\\")) return FALLBACK;
	try {
		if (new URL(value, origin).origin !== origin) return FALLBACK;
	} catch {
		return FALLBACK;
	}
	return value;
}
