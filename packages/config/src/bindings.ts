import { z } from "zod";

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
