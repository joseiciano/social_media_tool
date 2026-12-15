import { z } from "zod";

/** Canonical base64 of exactly 32 bytes: 43 characters and one `=`. */
const KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

function hasFunctions(value: unknown, names: readonly string[]): boolean {
	if (
		value === null ||
		(typeof value !== "object" && typeof value !== "function")
	) {
		return false;
	}
	return names.every(
		(name) => typeof (value as Record<string, unknown>)[name] === "function",
	);
}

/** A required string secret or variable. Never echoed in errors. */
export const secret = () => z.string().min(1);

/** A token encryption key: base64 of 32 bytes. Never echoed in errors. */
export const encryptionKey = () => z.string().regex(KEY_PATTERN);

/** An optional encryption key. An empty value counts as not set. */
export const optionalEncryptionKey = () =>
	z.preprocess(
		(value) => (value === "" ? undefined : value),
		encryptionKey().optional(),
	);

/** A required http(s) origin such as `https://app.example.com`. Parsed to its origin, so a path or trailing slash is dropped. */
export const originVar = () =>
	z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin);

/**
 * An optional ES256 private JWK as a JSON string: kty EC, crv P-256, x, y, d and a kid.
 * An empty value counts as not set. Never echoed in errors.
 */
export const optionalPrivateJwk = () =>
	z.preprocess(
		(value) => (value === "" ? undefined : value),
		z
			.string()
			.refine((value) => {
				try {
					const jwk = JSON.parse(value) as Record<string, unknown>;
					return (
						jwk.kty === "EC" &&
						jwk.crv === "P-256" &&
						["x", "y", "d", "kid"].every(
							(key) => typeof jwk[key] === "string" && jwk[key] !== "",
						)
					);
				} catch {
					return false;
				}
			})
			.optional(),
	);

/** An optional string variable. */
export const optionalVar = () => z.string().optional();

export const kvBinding = () =>
	z.custom<KVNamespace>((value) => hasFunctions(value, ["get", "put"]));

export const r2Binding = () =>
	z.custom<R2Bucket>((value) => hasFunctions(value, ["get", "put", "head"]));

export const workflowBinding = () =>
	z.custom<Workflow>((value) => hasFunctions(value, ["create", "get"]));

export const serviceBinding = () =>
	z.custom<Fetcher>((value) => hasFunctions(value, ["fetch"]));

export const rateLimitBinding = () =>
	z.custom<RateLimit>((value) => hasFunctions(value, ["limit"]));
