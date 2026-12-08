import { getDb, type Tx } from "@app/db";
import type { ChannelRef, PlatformId, ProviderId } from "../contract/types";
import {
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
	DuplicateChannelError,
	InvalidChannelCredentialError,
} from "./errors";

const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const INVALID_TEXT_REPRESENTATION = "22P02";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ChannelRow = {
	id: string;
	workspace_id: string;
	profile_id: string;
	platform: PlatformId;
	handle: string;
	display_name: string;
	publish_via: "api" | "buffer";
	vendor_channel_id: string;
	provider: ProviderId;
	status: "active" | "reconnect_needed";
};

const SELECT_CHANNEL = `SELECT c.id, c.workspace_id, c.profile_id, c.platform, c.handle, c.display_name,
		c.publish_via, c.vendor_channel_id, pc.provider, pc.status
	FROM channel c
	JOIN provider_credential pc ON pc.id = c.credential_id AND pc.workspace_id = c.workspace_id`;

function toChannelRef(row: ChannelRow): ChannelRef {
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		profileId: row.profile_id,
		platform: row.platform,
		handle: row.handle,
		displayName: row.display_name,
		publishVia: row.publish_via,
		vendorChannelId: row.vendor_channel_id,
		provider: row.provider,
		status: row.status,
	};
}

function errorCode(error: unknown): unknown {
	return typeof error === "object" && error !== null && "code" in error
		? error.code
		: undefined;
}

/** The channel, or `ChannelNotFoundError` when it is missing or in another workspace. */
export async function getChannel(
	workspaceId: string,
	channelId: string,
	db: Pick<Tx, "query"> = getDb(),
): Promise<ChannelRef> {
	const result = await db.query<ChannelRow>(
		`${SELECT_CHANNEL} WHERE c.workspace_id = $1 AND c.id = $2`,
		[workspaceId, channelId],
	);
	const row = result.rows[0];
	if (!row) throw new ChannelNotFoundError();
	return toChannelRef(row);
}

/** The workspace's channels in creation order, optionally of one profile. */
export async function listChannels(
	workspaceId: string,
	options: { profileId?: string } = {},
): Promise<ChannelRef[]> {
	const result = await getDb().query<ChannelRow>(
		`${SELECT_CHANNEL}
		WHERE c.workspace_id = $1 AND ($2::uuid IS NULL OR c.profile_id = $2)
		ORDER BY c.created_at, c.id`,
		[workspaceId, options.profileId ?? null],
	);
	return result.rows.map(toChannelRef);
}

export type ChannelHealth = {
	channelId: string;
	statusReason: string | null;
	accessExpiresAt: Date | null;
	refreshExpiresAt: Date | null;
};

/** The credential expiry and status reason of the workspace's channels, optionally of one profile. */
export async function listChannelHealth(
	workspaceId: string,
	options: { profileId?: string } = {},
): Promise<ChannelHealth[]> {
	const result = await getDb().query<{
		id: string;
		status_reason: string | null;
		access_expires_at: Date | null;
		refresh_expires_at: Date | null;
	}>(
		`SELECT c.id, pc.status_reason, pc.access_expires_at, pc.refresh_expires_at
		FROM channel c
		JOIN provider_credential pc ON pc.id = c.credential_id AND pc.workspace_id = c.workspace_id
		WHERE c.workspace_id = $1 AND ($2::uuid IS NULL OR c.profile_id = $2)
		ORDER BY c.created_at, c.id`,
		[workspaceId, options.profileId ?? null],
	);
	return result.rows.map((row) => ({
		channelId: row.id,
		statusReason: row.status_reason,
		accessExpiresAt: row.access_expires_at,
		refreshExpiresAt: row.refresh_expires_at,
	}));
}

export function logChannelCreated(
	workspaceId: string,
	channelId: string,
	input: Pick<NewChannel, "publishVia" | "platform">,
): void {
	console.log(
		JSON.stringify({
			level: "info",
			msg: "channel_created",
			channelId,
			workspaceId,
			provider: input.publishVia === "buffer" ? "buffer" : input.platform,
		}),
	);
}

export type NewChannel = {
	profileId: string;
	platform: PlatformId;
	externalAccountId: string;
	handle: string;
	displayName: string;
	publishVia: "api" | "buffer";
	credentialId: string;
	vendorChannelId: string;
};

/**
 * Create a channel in a profile of the workspace. The database refuses a credential of another
 * workspace or the wrong provider, and a second channel for the same account. With `tx` the insert
 * joins that transaction and the caller logs `channel_created` after it commits.
 */
export async function createChannel(
	workspaceId: string,
	input: NewChannel,
	tx?: Tx,
): Promise<ChannelRef> {
	const id = crypto.randomUUID();
	const db: Pick<Tx, "query"> = tx ?? getDb();
	try {
		const inserted = await db.query<{ id: string }>(
			`INSERT INTO channel
				(id, workspace_id, profile_id, platform, external_account_id, handle, display_name,
				publish_via, credential_id, vendor_channel_id)
			SELECT $1::uuid, $2::uuid, p.id, $4::text, $5::text, $6::text, $7::text, $8::text, $9::uuid, $10::text
			FROM profile p WHERE p.id = $3 AND p.workspace_id = $2
			RETURNING id`,
			[
				id,
				workspaceId,
				input.profileId,
				input.platform,
				input.externalAccountId,
				input.handle,
				input.displayName,
				input.publishVia,
				input.credentialId,
				input.vendorChannelId,
			],
		);
		if (inserted.rows.length === 0) throw new ChannelProfileNotFoundError();
	} catch (error) {
		const code = errorCode(error);
		if (code === UNIQUE_VIOLATION) throw new DuplicateChannelError();
		if (code === CHECK_VIOLATION) throw new InvalidChannelCredentialError();
		if (code === INVALID_TEXT_REPRESENTATION) {
			throw UUID.test(input.profileId)
				? new InvalidChannelCredentialError()
				: new ChannelProfileNotFoundError();
		}
		throw error;
	}
	if (!tx) logChannelCreated(workspaceId, id, input);
	return getChannel(workspaceId, id, db);
}

export type ConnectedAccount = {
	externalAccountId: string;
	profileId: string;
	profileName: string;
};

/** Of these external accounts, the ones the workspace already has a channel for, with their profile. */
export async function findConnectedAccounts(
	workspaceId: string,
	platform: PlatformId,
	externalAccountIds: string[],
): Promise<ConnectedAccount[]> {
	if (externalAccountIds.length === 0) return [];
	const result = await getDb().query<{
		external_account_id: string;
		profile_id: string;
		profile_name: string;
	}>(
		`SELECT c.external_account_id, c.profile_id, p.name AS profile_name
		FROM channel c
		JOIN profile p ON p.id = c.profile_id AND p.workspace_id = c.workspace_id
		WHERE c.workspace_id = $1 AND c.platform = $2 AND c.external_account_id = ANY($3::text[])
		ORDER BY c.created_at, c.id`,
		[workspaceId, platform, externalAccountIds],
	);
	return result.rows.map((row) => ({
		externalAccountId: row.external_account_id,
		profileId: row.profile_id,
		profileName: row.profile_name,
	}));
}

/** True when the profile exists in the workspace. */
export async function profileInWorkspace(
	workspaceId: string,
	profileId: string,
): Promise<boolean> {
	const result = await getDb().query(
		`SELECT 1 FROM profile WHERE id = $1 AND workspace_id = $2`,
		[profileId, workspaceId],
	);
	return result.rows.length > 0;
}

/** A channel's platform and the platform account id it posts as, or `ChannelNotFoundError`. */
export async function getChannelExternalAccountId(
	workspaceId: string,
	channelId: string,
): Promise<{ platform: PlatformId; externalAccountId: string }> {
	const result = await getDb().query<{
		platform: PlatformId;
		external_account_id: string;
	}>(
		"SELECT platform, external_account_id FROM channel WHERE id = $1 AND workspace_id = $2",
		[channelId, workspaceId],
	);
	const row = result.rows[0];
	if (!row) throw new ChannelNotFoundError();
	return { platform: row.platform, externalAccountId: row.external_account_id };
}
