import { getDb, type Tx, withTransaction } from "@app/db";
import { z } from "zod";
import type {
	Cred,
	NewCredential,
	ProviderId,
	RefreshedCredential,
} from "../contract/types";
import { StatusReason } from "../credentials/status-reasons";
import { decryptSecret, encryptSecret } from "../crypto/encrypt-secret";
import type { KeyRing } from "../crypto/key-ring";
import { ChannelNotFoundError, CredentialNotFoundError } from "./errors";

const TABLE = "provider_credential";

export type StoredCredential = {
	id: string;
	version: number;
	status: "active" | "reconnect_needed";
};

type CredentialRow = {
	status?: StoredCredential["status"];
	id: string;
	workspace_id: string;
	external_account_id: string;
	secret: Uint8Array;
	secret_key_id: string;
	access_expires_at: Date | null;
	refresh_expires_at: Date | null;
	scopes: string[];
	version?: number;
};

async function lockExisting(
	tx: Tx,
	workspaceId: string,
	provider: ProviderId,
	externalAccountId: string,
): Promise<string | undefined> {
	const result = await tx.query<{ id: string }>(
		`SELECT id FROM provider_credential
		WHERE workspace_id = $1 AND provider = $2 AND external_account_id = $3
		FOR UPDATE`,
		[workspaceId, provider, externalAccountId],
	);
	return result.rows[0]?.id;
}

/**
 * Store a credential for (workspace, provider, external account). A second call for the same
 * account keeps the row id, replaces the tokens, bumps `version` and sets status `active`.
 * The secret is encrypted with the row id as AAD, so the id is fixed before the write.
 */
export async function upsertCredential<T>(input: {
	keyRing: KeyRing;
	workspaceId: string;
	provider: ProviderId;
	credential: NewCredential<T>;
}): Promise<StoredCredential> {
	const { keyRing, workspaceId, provider, credential } = input;
	const plaintext = JSON.stringify(credential.secret);
	return withTransaction(async (tx) => {
		let existingId = await lockExisting(
			tx,
			workspaceId,
			provider,
			credential.externalAccountId,
		);
		if (existingId === undefined) {
			const id = crypto.randomUUID();
			const { blob, secretKeyId } = await encryptSecret({
				keyRing,
				table: TABLE,
				rowId: id,
				workspaceId,
				plaintext,
			});
			const inserted = await tx.query<{ id: string; version: number }>(
				`INSERT INTO provider_credential
					(id, workspace_id, provider, external_account_id, secret, secret_key_id,
					access_expires_at, refresh_expires_at, scopes)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
				ON CONFLICT (workspace_id, provider, external_account_id) DO NOTHING
				RETURNING id, version`,
				[
					id,
					workspaceId,
					provider,
					credential.externalAccountId,
					blob,
					secretKeyId,
					credential.accessExpiresAt,
					credential.refreshExpiresAt,
					credential.scopes,
				],
			);
			const row = inserted.rows[0];
			if (row) return { id: row.id, version: row.version, status: "active" };
			existingId = await lockExisting(
				tx,
				workspaceId,
				provider,
				credential.externalAccountId,
			);
			if (existingId === undefined) throw new CredentialNotFoundError();
		}
		const { blob, secretKeyId } = await encryptSecret({
			keyRing,
			table: TABLE,
			rowId: existingId,
			workspaceId,
			plaintext,
		});
		const updated = await tx.query<{ id: string; version: number }>(
			`UPDATE provider_credential
			SET secret = $3, secret_key_id = $4, access_expires_at = $5, refresh_expires_at = $6,
				scopes = $7, version = version + 1, status = 'active', status_reason = NULL,
				plan_limits = NULL, plan_limits_at = NULL, updated_at = now()
			WHERE id = $1 AND workspace_id = $2
			RETURNING id, version`,
			[
				existingId,
				workspaceId,
				blob,
				secretKeyId,
				credential.accessExpiresAt,
				credential.refreshExpiresAt,
				credential.scopes,
			],
		);
		const row = updated.rows[0];
		if (!row) throw new CredentialNotFoundError();
		return { id: row.id, version: row.version, status: "active" };
	});
}

/** Read one credential and decrypt its secret, parsed with the adapter's `secretSchema`. */
export async function getCredential<S extends z.ZodType>(input: {
	keyRing: KeyRing;
	workspaceId: string;
	credentialId: string;
	secretSchema: S;
}): Promise<Cred<z.infer<S>>> {
	const { keyRing, workspaceId, credentialId, secretSchema } = input;
	const result = await getDb().query<CredentialRow>(
		`SELECT id, workspace_id, external_account_id, secret, secret_key_id,
			access_expires_at, refresh_expires_at, scopes
		FROM provider_credential WHERE id = $1 AND workspace_id = $2`,
		[credentialId, workspaceId],
	);
	const row = result.rows[0];
	if (!row) throw new CredentialNotFoundError();
	const { plaintext } = await decryptSecret({
		keyRing,
		blob: new Uint8Array(row.secret),
		secretKeyId: row.secret_key_id,
		table: TABLE,
		rowId: row.id,
		workspaceId,
	});
	return credentialFromRow(row, plaintext, secretSchema);
}

function credentialFromRow<S extends z.ZodType>(
	row: CredentialRow,
	plaintext: string,
	secretSchema: S,
): Cred<z.infer<S>> {
	return {
		credentialId: row.id,
		workspaceId: row.workspace_id,
		externalAccountId: row.external_account_id,
		secret: secretSchema.parse(JSON.parse(plaintext)),
		accessExpiresAt: row.access_expires_at,
		refreshExpiresAt: row.refresh_expires_at,
		scopes: row.scopes,
	};
}

/** The credential id and status of a channel, or `ChannelNotFoundError` when it is not in the workspace. */
export async function getChannelCredentialRef(
	workspaceId: string,
	channelId: string,
): Promise<{ credentialId: string; status: StoredCredential["status"] }> {
	const result = await getDb().query<{
		credential_id: string;
		status: StoredCredential["status"];
	}>(
		`SELECT c.credential_id, pc.status
		FROM channel c
		JOIN provider_credential pc ON pc.id = c.credential_id AND pc.workspace_id = c.workspace_id
		WHERE c.workspace_id = $1 AND c.id = $2`,
		[workspaceId, channelId],
	);
	const row = result.rows[0];
	if (!row) throw new ChannelNotFoundError();
	return { credentialId: row.credential_id, status: row.status };
}

/** Lock one credential row inside a transaction and decrypt it. `status` is the status under the lock. */
export async function lockCredential<S extends z.ZodType>(
	tx: Tx,
	input: {
		keyRing: KeyRing;
		workspaceId: string;
		credentialId: string;
		secretSchema: S;
	},
): Promise<{
	cred: Cred<z.infer<S>>;
	status: StoredCredential["status"];
	version: number;
}> {
	const { keyRing, workspaceId, credentialId, secretSchema } = input;
	const result = await tx.query<CredentialRow>(
		`SELECT id, workspace_id, external_account_id, secret, secret_key_id,
			access_expires_at, refresh_expires_at, scopes, status, version
		FROM provider_credential WHERE id = $1 AND workspace_id = $2
		FOR UPDATE`,
		[credentialId, workspaceId],
	);
	const row = result.rows[0];
	if (!row?.status || row.version === undefined) {
		throw new CredentialNotFoundError();
	}
	const { plaintext } = await decryptSecret({
		keyRing,
		blob: new Uint8Array(row.secret),
		secretKeyId: row.secret_key_id,
		table: TABLE,
		rowId: row.id,
		workspaceId,
	});
	return {
		cred: credentialFromRow(row, plaintext, secretSchema),
		status: row.status,
		version: row.version,
	};
}

/** Write a refreshed token blob with the current key, bump `version` and set `last_refreshed_at`. Returns the new `version`. */
export async function writeRefreshedCredential<T>(
	tx: Tx,
	input: {
		keyRing: KeyRing;
		workspaceId: string;
		credentialId: string;
		refreshed: RefreshedCredential<T>;
		scopes: string[];
	},
): Promise<number> {
	const { keyRing, workspaceId, credentialId, refreshed } = input;
	const { blob, secretKeyId } = await encryptSecret({
		keyRing,
		table: TABLE,
		rowId: credentialId,
		workspaceId,
		plaintext: JSON.stringify(refreshed.secret),
	});
	const updated = await tx.query<{ version: number }>(
		`UPDATE provider_credential
		SET secret = $3, secret_key_id = $4, access_expires_at = $5, refresh_expires_at = $6,
			scopes = $7, version = version + 1, last_refreshed_at = now(), updated_at = now()
		WHERE id = $1 AND workspace_id = $2
		RETURNING version`,
		[
			credentialId,
			workspaceId,
			blob,
			secretKeyId,
			refreshed.accessExpiresAt,
			refreshed.refreshExpiresAt,
			refreshed.scopes ?? input.scopes,
		],
	);
	const row = updated.rows[0];
	if (!row) throw new CredentialNotFoundError();
	return row.version;
}

/** Mark a credential `reconnect_needed` with one phrase of the closed set. It never takes free text. */
export async function markReconnectNeeded(
	db: Pick<Tx, "query">,
	input: { workspaceId: string; credentialId: string; reason: StatusReason },
): Promise<void> {
	const reason = StatusReason.parse(input.reason);
	await db.query(
		`UPDATE provider_credential
		SET status = 'reconnect_needed', status_reason = $3, updated_at = now()
		WHERE id = $1 AND workspace_id = $2`,
		[input.credentialId, input.workspaceId, reason],
	);
}

export async function touchLastUsed(
	workspaceId: string,
	credentialId: string,
): Promise<void> {
	await getDb().query(
		`UPDATE provider_credential SET last_used_at = now()
		WHERE id = $1 AND workspace_id = $2`,
		[credentialId, workspaceId],
	);
}

/** The vendor account id a stored credential belongs to, or `CredentialNotFoundError`. */
export async function getCredentialAccountId(
	workspaceId: string,
	credentialId: string,
): Promise<string> {
	const result = await getDb().query<{ external_account_id: string }>(
		`SELECT external_account_id FROM provider_credential WHERE id = $1 AND workspace_id = $2`,
		[credentialId, workspaceId],
	);
	const row = result.rows[0];
	if (!row) throw new CredentialNotFoundError();
	return row.external_account_id;
}

/** True when a channel of the workspace uses the credential stored for this vendor account. */
export async function accountHasChannels(
	workspaceId: string,
	provider: ProviderId,
	externalAccountId: string,
): Promise<boolean> {
	const result = await getDb().query(
		`SELECT 1
		FROM provider_credential pc
		JOIN channel c ON c.credential_id = pc.id AND c.workspace_id = pc.workspace_id
		WHERE pc.workspace_id = $1 AND pc.provider = $2 AND pc.external_account_id = $3
		LIMIT 1`,
		[workspaceId, provider, externalAccountId],
	);
	return result.rows.length > 0;
}

/** The provider of a stored credential, or null when the row is gone. */
export async function getCredentialProvider(
	workspaceId: string,
	credentialId: string,
): Promise<ProviderId | null> {
	const result = await getDb().query<{ provider: ProviderId }>(
		`SELECT provider FROM provider_credential WHERE id = $1 AND workspace_id = $2`,
		[credentialId, workspaceId],
	);
	return result.rows[0]?.provider ?? null;
}

/** True when the credential row exists and no channel uses it. */
export async function isCredentialUnused(
	workspaceId: string,
	credentialId: string,
): Promise<boolean> {
	const result = await getDb().query(
		`SELECT 1 FROM provider_credential pc
		WHERE pc.id = $1 AND pc.workspace_id = $2
			AND NOT EXISTS (SELECT 1 FROM channel c WHERE c.credential_id = pc.id)`,
		[credentialId, workspaceId],
	);
	return result.rows.length === 1;
}

const FOREIGN_KEY_VIOLATION = "23503";

/**
 * Delete the credential row only while no channel uses it. The check and the delete are one
 * statement, and the channel foreign key (RESTRICT) refuses a delete that races a new channel.
 * Returns true when a row was deleted.
 */
export async function deleteCredentialIfUnused(
	workspaceId: string,
	credentialId: string,
): Promise<boolean> {
	try {
		const result = await getDb().query(
			`DELETE FROM provider_credential pc
			WHERE pc.id = $1 AND pc.workspace_id = $2
				AND NOT EXISTS (SELECT 1 FROM channel c WHERE c.credential_id = pc.id)`,
			[credentialId, workspaceId],
		);
		return result.rowCount === 1;
	} catch (error) {
		if (
			typeof error === "object" &&
			error !== null &&
			"code" in error &&
			error.code === FOREIGN_KEY_VIOLATION
		) {
			return false;
		}
		throw error;
	}
}

export type BufferCredentialRef = {
	id: string;
	planLimits: { channels: number } | null;
	planLimitsAt: Date | null;
};

const PlanLimitsJson = z.object({ channels: z.number().int().min(0) });

/** The workspace's active Buffer credential (the newest one), or null. Its cached plan limits come with it. */
export async function getActiveBufferCredential(
	workspaceId: string,
): Promise<BufferCredentialRef | null> {
	const result = await getDb().query<{
		id: string;
		plan_limits: unknown;
		plan_limits_at: Date | null;
	}>(
		`SELECT id, plan_limits, plan_limits_at FROM provider_credential
		WHERE workspace_id = $1 AND provider = 'buffer' AND status = 'active'
		ORDER BY EXISTS (SELECT 1 FROM channel c WHERE c.credential_id = provider_credential.id) DESC,
			created_at, id
		LIMIT 1`,
		[workspaceId],
	);
	const row = result.rows[0];
	if (!row) return null;
	const limits = PlanLimitsJson.safeParse(row.plan_limits);
	return {
		id: row.id,
		planLimits: limits.success ? limits.data : null,
		planLimitsAt: row.plan_limits_at,
	};
}

/** Cache the plan limits and the time they were read on the credential row. */
export async function writePlanLimits(
	workspaceId: string,
	credentialId: string,
	limits: { channels: number },
	readAt: Date,
	version: number,
): Promise<void> {
	// A write that lost a race with a new secret (version changed) is dropped: the limits belong to the old secret.
	await getDb().query(
		`UPDATE provider_credential SET plan_limits = $3::jsonb, plan_limits_at = $4
		WHERE id = $1 AND workspace_id = $2 AND version = $5`,
		[credentialId, workspaceId, JSON.stringify(limits), readAt, version],
	);
}

/** The status and `version` of a credential, or null when the row is gone. */
export async function getCredentialVersionStatus(
	workspaceId: string,
	credentialId: string,
): Promise<{
	status: StoredCredential["status"];
	version: number;
	refreshExpiresAt: Date | null;
} | null> {
	const result = await getDb().query<{
		status: StoredCredential["status"];
		version: number;
		refresh_expires_at: Date | null;
	}>(
		`SELECT status, version, refresh_expires_at FROM provider_credential WHERE id = $1 AND workspace_id = $2`,
		[credentialId, workspaceId],
	);
	const row = result.rows[0];
	return row
		? {
				status: row.status,
				version: row.version,
				refreshExpiresAt: row.refresh_expires_at,
			}
		: null;
}

/** The credential's current `version`. */
export async function getCredentialVersion(
	workspaceId: string,
	credentialId: string,
): Promise<number> {
	const result = await getDb().query<{ version: number }>(
		`SELECT version FROM provider_credential WHERE id = $1 AND workspace_id = $2`,
		[credentialId, workspaceId],
	);
	const row = result.rows[0];
	if (!row) throw new CredentialNotFoundError();
	return row.version;
}

/**
 * Replace the secret of a locked credential (for example after `selectOrganization`) with the
 * current key, bump `version` and drop the cached plan limits, because they belong to the old secret.
 * Returns the new `version`.
 */
export async function writeCredentialSecret<T>(
	tx: Tx,
	input: {
		keyRing: KeyRing;
		workspaceId: string;
		credentialId: string;
		secret: T;
	},
): Promise<number> {
	const { blob, secretKeyId } = await encryptSecret({
		keyRing: input.keyRing,
		table: TABLE,
		rowId: input.credentialId,
		workspaceId: input.workspaceId,
		plaintext: JSON.stringify(input.secret),
	});
	const updated = await tx.query<{ version: number }>(
		`UPDATE provider_credential
		SET secret = $3, secret_key_id = $4, version = version + 1,
			plan_limits = NULL, plan_limits_at = NULL, updated_at = now()
		WHERE id = $1 AND workspace_id = $2
		RETURNING version`,
		[input.credentialId, input.workspaceId, blob, secretKeyId],
	);
	const row = updated.rows[0];
	if (!row) throw new CredentialNotFoundError();
	return row.version;
}

/** How many channels of the workspace publish through Buffer. */
export async function countBufferChannels(
	workspaceId: string,
	db: Pick<Tx, "query"> = getDb(),
): Promise<number> {
	const result = await db.query<{ count: string }>(
		`SELECT count(*) AS count FROM channel WHERE workspace_id = $1 AND publish_via = 'buffer'`,
		[workspaceId],
	);
	return Number(result.rows[0]?.count ?? 0);
}
