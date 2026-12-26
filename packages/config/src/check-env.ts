import type { z } from "zod";
import {
	partialGroupKeys,
	providerSecretGroups,
	type SecretGroup,
} from "./provider-secrets";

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
 * Parses `env` against a Worker schema and checks each provider secret group is all set or
 * all missing. Throws a ConfigError that names each missing or invalid key. Only key names go
 * into the error, never values.
 */
export function checkEnv<S extends z.ZodObject>(
	worker: string,
	schema: S,
	env: unknown,
	groups: readonly SecretGroup[] = providerSecretGroups,
): z.output<S> {
	const result = schema.safeParse(env);
	const names = new Set<string>();
	if (!result.success) {
		for (const issue of result.error.issues) {
			names.add(String(issue.path[0] ?? "env"));
		}
	}
	for (const key of partialGroupKeys(env, groups)) names.add(key);
	if (result.success && names.size === 0) return result.data;
	throw new ConfigError(worker, [...names]);
}
