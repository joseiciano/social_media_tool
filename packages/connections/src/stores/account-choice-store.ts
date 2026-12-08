import { getDb, type Tx } from "@app/db";
import { z } from "zod";
import type { AccountCandidate, PlatformId } from "../contract/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Candidates = z.array(
	z.object({
		platform: z
			.enum(["linkedin", "x", "tiktok", "bluesky", "youtube", "fake"])
			.nullable(),
		externalAccountId: z.string(),
		vendorChannelId: z.string(),
		handle: z.string(),
		displayName: z.string(),
		disabledReason: z.string().optional(),
	}),
);

export type AccountChoice = {
	id: string;
	workspaceId: string;
	userId: string;
	credentialId: string;
	profileId: string;
	platform: PlatformId | null;
	candidates: AccountCandidate[];
};

type ChoiceRow = {
	id: string;
	workspace_id: string;
	user_id: string;
	credential_id: string;
	profile_id: string;
	platform: PlatformId | null;
	candidates: unknown;
};

const COLUMNS =
	"id, workspace_id, user_id, credential_id, profile_id, platform, candidates";

function toChoice(row: ChoiceRow): AccountChoice {
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		userId: row.user_id,
		credentialId: row.credential_id,
		profileId: row.profile_id,
		platform: row.platform,
		candidates: Candidates.parse(row.candidates),
	};
}

/** Remove the workspace's choices that are past their expiry. */
export async function deleteExpiredChoices(workspaceId: string): Promise<void> {
	await getDb().query(
		`DELETE FROM account_choice WHERE workspace_id = $1 AND expires_at <= now()`,
		[workspaceId],
	);
}

/** Store the accounts a sign-in returned (one per vendor channel id). The candidates hold no token. Returns the choice id. */
export async function createChoice(input: {
	workspaceId: string;
	userId: string;
	credentialId: string;
	profileId: string;
	platform: PlatformId | null;
	candidates: AccountCandidate[];
}): Promise<string> {
	const result = await getDb().query<{ id: string }>(
		`INSERT INTO account_choice
			(workspace_id, user_id, credential_id, profile_id, platform, candidates)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb)
		RETURNING id`,
		[
			input.workspaceId,
			input.userId,
			input.credentialId,
			input.profileId,
			input.platform,
			JSON.stringify(
				input.candidates.filter(
					(candidate, index, all) =>
						all.findIndex(
							(other) => other.vendorChannelId === candidate.vendorChannelId,
						) === index,
				),
			),
		],
	);
	const row = result.rows[0];
	if (!row) throw new Error("account_choice insert returned no row");
	return row.id;
}

/** The user's live choice in the workspace, or null when it is missing, expired or someone else's. */
export async function getChoice(
	workspaceId: string,
	userId: string,
	choiceId: string,
): Promise<AccountChoice | null> {
	if (!UUID.test(choiceId)) return null;
	const result = await getDb().query<ChoiceRow>(
		`SELECT ${COLUMNS} FROM account_choice
		WHERE id = $1 AND workspace_id = $2 AND user_id = $3 AND expires_at > now()`,
		[choiceId, workspaceId, userId],
	);
	const row = result.rows[0];
	return row ? toChoice(row) : null;
}

/**
 * Take the choice out of the table in one statement inside the caller's transaction, so one choice
 * is used once. A rollback puts it back.
 */
export async function takeChoice(
	tx: Tx,
	workspaceId: string,
	userId: string,
	choiceId: string,
): Promise<AccountChoice | null> {
	if (!UUID.test(choiceId)) return null;
	const result = await tx.query<ChoiceRow>(
		`DELETE FROM account_choice
		WHERE id = $1 AND workspace_id = $2 AND user_id = $3 AND expires_at > now()
		RETURNING ${COLUMNS}`,
		[choiceId, workspaceId, userId],
	);
	const row = result.rows[0];
	return row ? toChoice(row) : null;
}
