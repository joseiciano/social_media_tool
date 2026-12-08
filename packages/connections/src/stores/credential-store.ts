import { getDb, type Tx, withTransaction } from "@app/db";
import type { z } from "zod";
import type { Cred, NewCredential, ProviderId } from "../contract/types";
import { decryptSecret, encryptSecret } from "../crypto/encrypt-secret";
import type { KeyRing } from "../crypto/key-ring";
import { CredentialNotFoundError } from "./errors";

const TABLE = "provider_credential";

export type StoredCredential = {
	id: string;
	version: number;
	status: "active" | "reconnect_needed";
};

type CredentialRow = {
	id: string;
	workspace_id: string;
	external_account_id: string;
	secret: Uint8Array;
	secret_key_id: string;
	access_expires_at: Date | null;
	refresh_expires_at: Date | null;
	scopes: string[];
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
				updated_at = now()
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
