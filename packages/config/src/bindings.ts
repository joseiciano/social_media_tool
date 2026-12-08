import { z } from "zod";

const KEY_BYTES = 32;

function isKey32(value: string): boolean {
	try {
		return atob(value).length === KEY_BYTES;
	} catch {
		return false;
	}
}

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
export const encryptionKey = () => z.string().refine(isKey32);

/** A required http(s) origin such as `https://app.example.com`. Parsed to its origin, so a path or trailing slash is dropped. */
export const originVar = () =>
	z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin);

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
