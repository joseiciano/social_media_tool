import type { z } from "zod";

export class ConfigError extends Error {
	readonly missing: readonly string[];

	constructor(worker: string, missing: readonly string[]) {
		super(
			`${worker} Worker is missing or has invalid configuration: ${missing.join(", ")}`,
		);
		this.name = "ConfigError";
		this.missing = missing;
	}
}

/**
 * Parses `env` against a Worker schema. Throws a ConfigError that names each
 * missing or invalid key. Only key names go into the error, never values.
 */
export function checkEnv<S extends z.ZodObject>(
	worker: string,
	schema: S,
	env: unknown,
): z.output<S> {
	const result = schema.safeParse(env);
	if (result.success) return result.data;
	const names = new Set<string>();
	for (const issue of result.error.issues) {
		names.add(String(issue.path[0] ?? "env"));
	}
	throw new ConfigError(worker, [...names]);
}
