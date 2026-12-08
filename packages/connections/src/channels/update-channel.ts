import { withTransaction } from "@app/db";
import { z } from "zod";
import { logConnectEvent } from "../oauth/log";
import {
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
} from "../stores/errors";

/** The changes one Save applies. Ticket 13 adds `publishVia` and `bufferChannelId`. */
export const UpdateChannelInput = z.object({
	channelId: z.uuid(),
	profileId: z.uuid().optional(),
});
export type UpdateChannelInput = z.infer<typeof UpdateChannelInput>;

/**
 * Apply staged changes to one channel of the workspace in one transaction. Both the channel id and
 * the profile id are checked against the workspace: a channel of another workspace is
 * `ChannelNotFoundError`, a profile of another workspace is `ChannelProfileNotFoundError`, and
 * nothing changes. A move to the current profile changes nothing and logs nothing. Needs a DB scope.
 */
export async function updateChannel(input: {
	workspaceId: string;
	channelId: string;
	profileId?: string;
	requestId?: string;
}): Promise<{ changed: string[] }> {
	const { workspaceId, requestId } = input;
	const parsed = UpdateChannelInput.safeParse({
		channelId: input.channelId,
		profileId: input.profileId,
	});
	if (!parsed.success) {
		const profileBad = parsed.error.issues.some(
			(issue) => issue.path[0] === "profileId",
		);
		throw profileBad
			? new ChannelProfileNotFoundError()
			: new ChannelNotFoundError();
	}
	const { channelId, profileId } = parsed.data;

	const outcome = await withTransaction(async (tx) => {
		const found = await tx.query<{
			profile_id: string;
			credential_id: string;
			provider: string;
		}>(
			`SELECT c.profile_id, c.credential_id, pc.provider
			FROM channel c
			JOIN provider_credential pc ON pc.id = c.credential_id
			WHERE c.id = $1 AND c.workspace_id = $2
			FOR UPDATE OF c`,
			[channelId, workspaceId],
		);
		const channel = found.rows[0];
		if (!channel) throw new ChannelNotFoundError();

		const changed: string[] = [];
		if (profileId !== undefined) {
			const profile = await tx.query(
				"SELECT 1 FROM profile WHERE id = $1 AND workspace_id = $2",
				[profileId, workspaceId],
			);
			if (profile.rows.length === 0) throw new ChannelProfileNotFoundError();
			if (profileId !== channel.profile_id) {
				await tx.query(
					"UPDATE channel SET profile_id = $1, updated_at = now() WHERE id = $2 AND workspace_id = $3",
					[profileId, channelId, workspaceId],
				);
				changed.push("profile_id");
			}
		}
		return { changed, channel };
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
	return { changed: outcome.changed };
}
