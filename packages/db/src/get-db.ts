/// <reference path="./node-async-hooks.d.ts" />
import { AsyncLocalStorage } from "node:async_hooks";
import { Pool } from "@neondatabase/serverless";
import { applyNeonConfig, type DbConfig } from "./neon-config";

export type DbScope = {
	config: DbConfig;
	pool: Pool | undefined;
	ended: boolean;
};

const scopeStorage = new AsyncLocalStorage<DbScope>();

export function createDbScope(config: DbConfig): DbScope {
	return { config, pool: undefined, ended: false };
}

export function runInDbScope<T>(scope: DbScope, fn: () => T): T {
	return scopeStorage.run(scope, fn);
}

export function getDb(): Pool {
	const scope = scopeStorage.getStore();
	if (!scope) {
		throw new Error("getDb() called outside a request or step scope");
	}
	if (scope.ended) {
		throw new Error("getDb() called after the pool was ended");
	}
	if (!scope.pool) {
		applyNeonConfig(scope.config);
		scope.pool = new Pool({
			connectionString: scope.config.connectionString,
			max: 2,
		});
		scope.pool.on("error", (error: Error) => {
			if (scope.ended) return;
			console.error(
				JSON.stringify({
					level: "error",
					msg: "db_pool_error",
					error: error.message,
				}),
			);
		});
	}
	return scope.pool;
}

export async function endDbScope(scope: DbScope): Promise<void> {
	if (scope.ended) return;
	scope.ended = true;
	const pool = scope.pool;
	scope.pool = undefined;
	if (pool) await pool.end();
}

/** Run one Workflow step with its own pool, ended before the step returns. */
export async function withStepDb<T>(
	config: DbConfig,
	fn: () => Promise<T>,
): Promise<T> {
	const scope = createDbScope(config);
	try {
		return await runInDbScope(scope, fn);
	} finally {
		await endDbScope(scope);
	}
}
