import { env as workerEnv } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { ZodError } from "zod";
import type { ProviderAdapter } from "./contract/adapter";
import type { AdapterCtx } from "./contract/types";
import { SecretDecryptionError } from "./crypto/encrypt-secret";
import { createKeyRing } from "./crypto/key-ring";
import { isTypedError } from "./errors";
import { logConnectEvent } from "./oauth/log";
import { ProviderIdSchema, providerDisplayName } from "./oauth/result-codes";
import { getAdapter as getRegisteredAdapter } from "./registry";
import { getCredential } from "./stores/credential-store";
import { CredentialNotFoundError } from "./stores/errors";

export const REVOKE_TIMEOUT_MS = 15_000;

/** What the account deletion entry needs from the outside. Tests pass a stub adapter list. */
export type AccountDeletionDeps = {
	/** Default: the Worker's `env`. */
	env?: Env;
	/** Default: the provider registry. */
	getAdapter?: (providerId: string, env: Env) => ProviderAdapter;
	/** Vendor HTTP goes through this. Default: the global `fetch`. */
	fetch?: typeof fetch;
	/** Default 15 seconds. */
	revokeTimeoutMs?: number;
};

function adapterIfKnown(
	deps: AccountDeletionDeps,
	providerId: string,
	env: Env,
): ProviderAdapter | null {
	try {
		return (deps.getAdapter ?? getRegisteredAdapter)(providerId, env);
	} catch {
		return null;
	}
}

function displayNameOf(
	provider: string,
	adapter: ProviderAdapter | null,
): string {
	if (adapter) return adapter.displayName;
	const known = ProviderIdSchema.safeParse(provider);
	return known.success ? providerDisplayName(known.data) : provider;
}

function joinNames(names: string[]): string {
	if (names.length <= 1) return names.join("");
	return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The confirmation lines for the `connections` entry. Counts are channels, not credentials. The first line counts the
 * accounts whose provider can revoke; a second line names only the providers in use that cannot. Needs a DB scope.
 */
export async function summarizeConnections(
	workspaceId: string,
	deps: AccountDeletionDeps = {},
): Promise<string[]> {
	const env = deps.env ?? workerEnv;
	const result = await getDb().query<{ provider: string; count: number }>(
		`SELECT pc.provider, count(*)::int AS count
		FROM channel c
		JOIN provider_credential pc ON pc.id = c.credential_id AND pc.workspace_id = c.workspace_id
		WHERE c.workspace_id = $1
		GROUP BY pc.provider
		ORDER BY pc.provider`,
		[workspaceId],
	);
	let revoked = 0;
	const noRevoke: string[] = [];
	for (const row of result.rows) {
		const adapter = adapterIfKnown(deps, row.provider, env);
		if (adapter?.capabilities.revoke && adapter.revoke) {
			revoked += row.count;
		} else {
			noRevoke.push(displayNameOf(row.provider, adapter));
		}
	}
	const lines: string[] = [];
	if (revoked === 1) {
		lines.push(
			"1 connected account is disconnected, and our access to it is removed.",
		);
	} else if (revoked > 1) {
		lines.push(
			`${revoked} connected accounts are disconnected, and our access to each one is removed.`,
		);
	}
	if (noRevoke.length > 0) {
		noRevoke.sort((a, b) => a.localeCompare(b));
		const one = noRevoke.length === 1;
		lines.push(
			`${joinNames(noRevoke)} ${one ? "has" : "have"} no way for us to remove our access. Remove the app in ${one ? "its" : "their"} settings if you want it gone before the sign-in expires.`,
		);
	}
	return lines;
}

function failureReason(error: unknown, timedOut: boolean): string {
	if (timedOut) return "timeout";
	return isTypedError(error) ? error.name : "unexpected_error";
}

async function revokeWithTimeout(
	adapter: ProviderAdapter,
	baseCtx: AdapterCtx,
	cred: Parameters<NonNullable<ProviderAdapter["revoke"]>>[1],
	timeoutMs: number,
): Promise<{ timedOut: boolean }> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const controller = new AbortController();
	const baseFetch = baseCtx.fetch;
	const ctx: AdapterCtx = {
		...baseCtx,
		fetch: ((input, init) =>
			baseFetch(input, { ...init, signal: controller.signal })) as typeof fetch,
	};
	const timedOut = new Promise<{ timedOut: true }>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve({ timedOut: true });
		}, timeoutMs);
	});
	try {
		const done = (async () => {
			await adapter.revoke?.(ctx, cred);
			return { timedOut: false as const };
		})();
		// A late rejection after the timeout must not become an unhandled rejection.
		done.catch(() => undefined);
		return await Promise.race([done, timedOut]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Revokes every credential of the workspace whose provider can. A vendor failure is logged with the credential id and
 * provider and the next credential is tried; only a database error fails the step. Safe to run again. Opens its own DB scope.
 */
export async function cleanupConnections(
	workspaceId: string,
	deps: AccountDeletionDeps = {},
): Promise<void> {
	const env = deps.env ?? workerEnv;
	const timeoutMs = deps.revokeTimeoutMs ?? REVOKE_TIMEOUT_MS;
	const previousKey = (env as Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string })
		.TOKEN_ENCRYPTION_KEY_PREVIOUS;
	await withStepDb(
		{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
		async () => {
			const keyRing = await createKeyRing({
				current: env.TOKEN_ENCRYPTION_KEY,
				...(previousKey ? { previous: previousKey } : {}),
			});
			const rows = await getDb().query<{ id: string; provider: string }>(
				"SELECT id, provider FROM provider_credential WHERE workspace_id = $1 ORDER BY id",
				[workspaceId],
			);
			const fetcher = deps.fetch ?? globalThis.fetch.bind(globalThis);
			const adapterCtx: AdapterCtx = {
				env,
				fetch: fetcher,
				log: (msg, fields) => console.log(JSON.stringify({ msg, ...fields })),
				now: () => new Date(),
			};
			for (const row of rows.rows) {
				const adapter = adapterIfKnown(deps, row.provider, env);
				if (!adapter?.capabilities.revoke || !adapter.revoke) continue;
				const fields = {
					provider: row.provider,
					credentialId: row.id,
					workspaceId,
				};
				let cred: Awaited<ReturnType<typeof getCredential>>;
				try {
					cred = await getCredential({
						keyRing,
						workspaceId,
						credentialId: row.id,
						secretSchema: adapter.secretSchema,
					});
				} catch (error) {
					// A row that cannot be read as a credential is not a database error: log it and go on.
					if (
						error instanceof CredentialNotFoundError ||
						error instanceof SecretDecryptionError ||
						error instanceof SyntaxError ||
						error instanceof ZodError
					) {
						logConnectEvent("revoke_failed", {
							...fields,
							reason: error.name,
						});
						continue;
					}
					throw error;
				}
				try {
					const { timedOut } = await revokeWithTimeout(
						adapter,
						adapterCtx,
						cred,
						timeoutMs,
					);
					if (timedOut) {
						logConnectEvent("revoke_failed", { ...fields, reason: "timeout" });
					} else {
						logConnectEvent("revoke_succeeded", fields);
					}
				} catch (error) {
					logConnectEvent("revoke_failed", {
						...fields,
						reason: failureReason(error, false),
					});
				}
			}
		},
	);
}
