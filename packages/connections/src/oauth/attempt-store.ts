import { getDb } from "@app/db";
import { decryptSecret, encryptSecret } from "../crypto/encrypt-secret";
import type { KeyRing } from "../crypto/key-ring";

const TABLE = "oauth_attempt";

export type Intent =
	| "connect"
	| "reconnect"
	| "switch_to_api"
	| "connect_buffer";

export type OauthAttempt = {
	stateHash: string;
	workspaceId: string;
	userId: string;
	provider: string;
	intent: Intent;
	profileId: string | null;
	platform: string | null;
	channelId: string | null;
	/** `switch_to_api`: the staged changes to apply when the sign-in returns. */
	stagedChanges: unknown;
	pending: unknown;
	expiresAt: Date;
};

type AttemptRow = {
	state_hash: string;
	workspace_id: string;
	user_id: string;
	provider: string;
	intent: Intent;
	profile_id: string | null;
	platform: string | null;
	channel_id: string | null;
	staged_changes: unknown;
	pending: Uint8Array | null;
	expires_at: Date;
};

/** SHA-256 of the state, in hex. Only the hash is stored. */
export async function hashState(state: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(state),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/** 32 random bytes, base64url. */
export function newState(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/** Remove the workspace's attempts that are past their expiry. */
export async function deleteExpiredAttempts(
	workspaceId: string,
): Promise<void> {
	await getDb().query(
		`DELETE FROM oauth_attempt WHERE workspace_id = $1 AND expires_at <= now()`,
		[workspaceId],
	);
}

/** Store an attempt under the hash of `state`. `pending` is encrypted when the adapter has any. */
export async function createAttempt(input: {
	keyRing: KeyRing;
	state: string;
	workspaceId: string;
	userId: string;
	provider: string;
	intent: Intent;
	profileId: string | null;
	platform: string | null;
	channelId: string | null;
	stagedChanges?: unknown;
	pending: unknown;
}): Promise<void> {
	const stateHash = await hashState(input.state);
	let blob: Uint8Array | null = null;
	if (input.pending !== null && input.pending !== undefined) {
		const encrypted = await encryptSecret({
			keyRing: input.keyRing,
			table: TABLE,
			rowId: stateHash,
			workspaceId: input.workspaceId,
			plaintext: JSON.stringify(input.pending),
		});
		blob = encrypted.blob;
	}
	await getDb().query(
		`INSERT INTO oauth_attempt
			(state_hash, workspace_id, user_id, provider, intent, profile_id, platform, channel_id, staged_changes, pending)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
		[
			stateHash,
			input.workspaceId,
			input.userId,
			input.provider,
			input.intent,
			input.profileId,
			input.platform,
			input.channelId,
			input.stagedChanges === undefined || input.stagedChanges === null
				? null
				: JSON.stringify(input.stagedChanges),
			blob,
		],
	);
}

/**
 * Take the attempt for this state out of the table in one statement, so a state works once.
 * Returns null when there is no such attempt. The caller checks user, workspace and expiry.
 */
export async function consumeAttempt(input: {
	keyRing: KeyRing;
	state: string;
}): Promise<OauthAttempt | null> {
	const stateHash = await hashState(input.state);
	const result = await getDb().query<AttemptRow>(
		`DELETE FROM oauth_attempt WHERE state_hash = $1
		RETURNING state_hash, workspace_id, user_id, provider, intent, profile_id, platform,
			channel_id, staged_changes, pending, expires_at`,
		[stateHash],
	);
	const row = result.rows[0];
	if (!row) return null;
	let pending: unknown = null;
	if (row.pending) {
		const { plaintext } = await decryptSecret({
			keyRing: input.keyRing,
			blob: new Uint8Array(row.pending),
			secretKeyId: input.keyRing.currentKeyId,
			table: TABLE,
			rowId: row.state_hash,
			workspaceId: row.workspace_id,
		});
		pending = JSON.parse(plaintext);
	}
	return {
		stateHash: row.state_hash,
		workspaceId: row.workspace_id,
		userId: row.user_id,
		provider: row.provider,
		intent: row.intent,
		profileId: row.profile_id,
		platform: row.platform,
		channelId: row.channel_id,
		stagedChanges: row.staged_changes,
		pending,
		expiresAt: row.expires_at,
	};
}
