import { getDb, type Tx, withTransaction } from "@app/db";
import { z } from "zod";
import { getBufferChannels } from "../buffer/get-buffer-channels";
import { readPlanLimits } from "../buffer/plan-limits";
import { bufferSwitchPlatforms } from "../buffer/switch-platforms";
import type { PlatformId } from "../contract/types";
import type { CredentialDeps } from "../credentials/with-channel-credential";
import { releaseCredentialLater } from "../jobs/credential-release";
import { logConnectEvent } from "../oauth/log";
import { countBufferChannels } from "../stores/credential-store";
import {
	BufferChannelNotFoundError,
	BufferLimitReachedError,
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
	PublishMethodChangeRefusedError,
} from "../stores/errors";

/** The changes one Save applies. */
export const UpdateChannelInput = z.object({
	channelId: z.uuid(),
	profileId: z.uuid().optional(),
	/** `api` is refused here: Buffer to API goes through the platform sign-in (`switch_to_api`). */
	publishVia: z.enum(["api", "buffer"]).optional(),
	/** With `publishVia: "buffer"`: the Buffer channel (its `vendorChannelId`) that names this account. */
	bufferChannelId: z.string().min(1).max(200).optional(),
});
export type UpdateChannelInput = z.infer<typeof UpdateChannelInput>;

/**
 * Move a channel to another profile inside a transaction. The profile must belong to the
 * workspace. Returns true when the profile changed.
 */
export async function moveToProfile(
	tx: Tx,
	input: {
		workspaceId: string;
		channelId: string;
		profileId: string;
		currentProfileId: string;
	},
): Promise<boolean> {
	const profile = await tx.query(
		"SELECT 1 FROM profile WHERE id = $1 AND workspace_id = $2",
		[input.profileId, input.workspaceId],
	);
	if (profile.rows.length === 0) throw new ChannelProfileNotFoundError();
	if (input.profileId === input.currentProfileId) return false;
	await tx.query(
		"UPDATE channel SET profile_id = $1, updated_at = now() WHERE id = $2 AND workspace_id = $3",
		[input.profileId, input.channelId, input.workspaceId],
	);
	return true;
}

/** True when no channel of the workspace uses the credential any more. Run inside the transaction that changed the channel. */
export async function credentialUnused(
	tx: Tx,
	input: { workspaceId: string; credentialId: string },
): Promise<boolean> {
	const left = await tx.query(
		"SELECT 1 FROM channel WHERE credential_id = $1 AND workspace_id = $2 LIMIT 1",
		[input.credentialId, input.workspaceId],
	);
	return left.rows.length === 0;
}

/** After the commit: release a credential the change left without a channel. A failed start is logged and never fails the change. */
export async function startRelease(input: {
	workspaceId: string;
	credentialId: string;
	provider: string;
	channelId: string;
	requestId?: string | undefined;
}): Promise<void> {
	try {
		await releaseCredentialLater(input.workspaceId, input.credentialId);
	} catch {
		logConnectEvent("credential_release_not_started", {
			provider: input.provider,
			credentialId: input.credentialId,
			channelId: input.channelId,
			workspaceId: input.workspaceId,
			reason: "start_failed",
			...(input.requestId ? { requestId: input.requestId } : {}),
		});
	}
}

type ChannelRow = {
	profile_id: string;
	credential_id: string;
	provider: string;
	platform: PlatformId;
	external_account_id: string;
	publish_via: "api" | "buffer";
};

const SELECT_CHANNEL = `SELECT c.profile_id, c.credential_id, pc.provider, c.platform,
		c.external_account_id, c.publish_via
	FROM channel c
	JOIN provider_credential pc ON pc.id = c.credential_id
	WHERE c.id = $1 AND c.workspace_id = $2`;

/**
 * Apply staged changes to one channel of the workspace in one transaction. Both the channel id and
 * the profile id are checked against the workspace: a channel of another workspace is
 * `ChannelNotFoundError`, a profile of another workspace is `ChannelProfileNotFoundError`, and
 * nothing changes. A move to the current profile changes nothing and logs nothing.
 *
 * A method change API to Buffer needs `deps` and `bufferChannelId`. The platform must be in
 * `bufferSwitchPlatforms`, the Buffer channel must name the same platform account as this channel
 * (`serviceId` = `external_account_id`, never the handle), and the Buffer channel count is checked
 * under a `FOR UPDATE` lock on the workspace row, so two requests cannot pass the limit. A
 * credential no channel uses afterwards gets a `credential-release` job. Buffer to API is refused:
 * it needs the platform sign-in. Needs a DB scope.
 */
export async function updateChannel(input: {
	workspaceId: string;
	channelId: string;
	profileId?: string;
	publishVia?: "api" | "buffer";
	bufferChannelId?: string;
	deps?: CredentialDeps;
	requestId?: string;
}): Promise<{ changed: string[] }> {
	const { workspaceId, requestId } = input;
	const parsed = UpdateChannelInput.safeParse({
		channelId: input.channelId,
		profileId: input.profileId,
		publishVia: input.publishVia,
		bufferChannelId: input.bufferChannelId,
	});
	if (!parsed.success) {
		const profileBad = parsed.error.issues.some(
			(issue) => issue.path[0] === "profileId",
		);
		throw profileBad
			? new ChannelProfileNotFoundError()
			: new ChannelNotFoundError();
	}
	const { channelId, profileId, publishVia, bufferChannelId } = parsed.data;

	const before = await getChannelRow(workspaceId, channelId);
	const methodChange =
		publishVia !== undefined && publishVia !== before.publish_via;
	let bufferCredentialId: string | null = null;
	if (methodChange) {
		if (publishVia === "api")
			throw new PublishMethodChangeRefusedError("needs_sign_in");
		if (!input.deps)
			throw new Error("updateChannel needs deps for a method change");
		if (!bufferSwitchPlatforms(input.deps.env).includes(before.platform)) {
			throw new PublishMethodChangeRefusedError("platform_not_switchable");
		}
		bufferCredentialId = await matchBufferChannel(
			input.deps,
			workspaceId,
			before,
			bufferChannelId,
		);
	}

	const outcome = await withTransaction(async (tx) => {
		if (bufferCredentialId) {
			await tx.query("SELECT id FROM workspace WHERE id = $1 FOR UPDATE", [
				workspaceId,
			]);
		}
		const found = await tx.query<ChannelRow>(
			`${SELECT_CHANNEL} FOR UPDATE OF c`,
			[channelId, workspaceId],
		);
		const channel = found.rows[0];
		if (!channel) throw new ChannelNotFoundError();

		const changed: string[] = [];
		let freedCredentialId: string | null = null;
		if (profileId !== undefined) {
			const moved = await moveToProfile(tx, {
				workspaceId,
				channelId,
				profileId,
				currentProfileId: channel.profile_id,
			});
			if (moved) changed.push("profile_id");
		}
		if (bufferCredentialId && channel.publish_via === "api") {
			await assertBufferRoom(tx, workspaceId, bufferCredentialId);
			await tx.query(
				`UPDATE channel SET publish_via = 'buffer', credential_id = $1, vendor_channel_id = $2,
					updated_at = now()
				WHERE id = $3 AND workspace_id = $4`,
				[bufferCredentialId, bufferChannelId, channelId, workspaceId],
			);
			changed.push("publish_via");
			if (
				await credentialUnused(tx, {
					workspaceId,
					credentialId: channel.credential_id,
				})
			) {
				freedCredentialId = channel.credential_id;
			}
		}
		return { changed, channel, freedCredentialId };
	});

	if (outcome.changed.length > 0) {
		logConnectEvent("channel_changed", {
			provider: outcome.channel.provider,
			credentialId: outcome.channel.credential_id,
			channelId,
			workspaceId,
			changedFields: outcome.changed,
			...(requestId ? { requestId } : {}),
		});
	}
	if (outcome.freedCredentialId) {
		await startRelease({
			workspaceId,
			credentialId: outcome.freedCredentialId,
			provider: outcome.channel.provider,
			channelId,
			requestId,
		});
	}
	return { changed: outcome.changed };
}

async function getChannelRow(
	workspaceId: string,
	channelId: string,
): Promise<ChannelRow> {
	const found = await getDb().query<ChannelRow>(SELECT_CHANNEL, [
		channelId,
		workspaceId,
	]);
	const channel = found.rows[0];
	if (!channel) throw new ChannelNotFoundError();
	return channel;
}

/**
 * The Buffer credential that holds the Buffer channel `bufferChannelId`, provided that channel
 * names this channel's platform account. Ids only: handles never decide. Also refreshes the cached
 * plan limits, which the transaction then reads.
 */
async function matchBufferChannel(
	deps: CredentialDeps,
	workspaceId: string,
	channel: ChannelRow,
	bufferChannelId: string | undefined,
): Promise<string> {
	if (!bufferChannelId) throw new BufferChannelNotFoundError();
	const listed = await getBufferChannels(deps, workspaceId, channel.platform);
	const match = listed?.accounts.find(
		(account) =>
			account.platform === channel.platform &&
			account.vendorChannelId === bufferChannelId &&
			account.externalAccountId === channel.external_account_id,
	);
	if (!listed || !match) throw new BufferChannelNotFoundError();
	try {
		await readPlanLimits(deps, workspaceId);
	} catch {
		// A failed read leaves the cache as it is; an unknown limit fails closed below.
	}
	return listed.credentialId;
}

/** Under the workspace row lock: one more Buffer channel must fit the cached plan limit. An unknown limit refuses. */
async function assertBufferRoom(
	tx: Tx,
	workspaceId: string,
	credentialId: string,
): Promise<void> {
	const credential = await tx.query<{ plan_limits: unknown }>(
		"SELECT plan_limits FROM provider_credential WHERE id = $1 AND workspace_id = $2",
		[credentialId, workspaceId],
	);
	const limit = z
		.object({ channels: z.number() })
		.safeParse(credential.rows[0]?.plan_limits);
	if (
		!limit.success ||
		(await countBufferChannels(workspaceId, tx)) + 1 > limit.data.channels
	) {
		throw new BufferLimitReachedError();
	}
}
