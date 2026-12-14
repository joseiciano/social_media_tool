import {
	ChannelNotFoundError,
	getAdapter,
	getChannel,
	listChannels,
	type PlatformId,
	providerDisplayName,
} from "@app/connections";
import { getDb } from "@app/db";
import { listVideos } from "@app/media";
import { z } from "zod";
import { captionLength, checkPost } from "./checks";
import { MAX_TARGETS } from "./schedule-window";

export type ComposerVideo = {
	id: string;
	name: string;
	durationSeconds: number;
};

export type ComposerAccount = {
	id: string;
	platform: PlatformId;
	handle: string;
	publishVia: "api" | "buffer";
	status: "active" | "reconnect_needed";
	/** Null when the platform's module is not available on this server. */
	captionMaxLength: number | null;
};

export type ComposerProfileData = {
	videos: ComposerVideo[];
	accounts: ComposerAccount[];
};

type AdapterOf = typeof getAdapter;

/**
 * The ready videos and the accounts of one profile of the workspace, or null when the profile is not in the workspace.
 * Needs a database scope; the workspace id comes from the session.
 */
export async function getComposerData(input: {
	env: Env;
	workspaceId: string;
	profileId: string;
	adapterOf?: AdapterOf;
}): Promise<ComposerProfileData | null> {
	const { env, workspaceId, profileId } = input;
	const adapterOf = input.adapterOf ?? getAdapter;
	const profile = await getDb().query(
		"SELECT 1 FROM profile WHERE id = $1 AND workspace_id = $2",
		[profileId, workspaceId],
	);
	if (profile.rows.length === 0) return null;
	const [videos, channels] = await Promise.all([
		listVideos(workspaceId, { profileId }),
		listChannels(workspaceId, { profileId }),
	]);
	return {
		videos: videos.flatMap((video) =>
			video.status === "ready" && video.durationSeconds !== null
				? [
						{
							id: video.id,
							name: video.name,
							durationSeconds: video.durationSeconds,
						},
					]
				: [],
		),
		accounts: channels.map((channel) => {
			let captionMaxLength: number | null = null;
			try {
				captionMaxLength = adapterOf(channel.provider, env).videoRules(
					channel.platform,
				).captionMaxLength;
			} catch {
				captionMaxLength = null;
			}
			return {
				id: channel.id,
				platform: channel.platform,
				handle: channel.handle,
				publishVia: channel.publishVia,
				status: channel.status,
				captionMaxLength,
			};
		}),
	};
}

const CheckComposerInput = z.object({
	workspaceId: z.uuid(),
	profileId: z.uuid(),
	videoId: z.uuid().nullable(),
	channelIds: z.array(z.uuid()).max(MAX_TARGETS),
	caption: z.string(),
});
export type CheckComposerInput = z.input<typeof CheckComposerInput>;

export type ComposerCheckLine = {
	channelId: string;
	ok: boolean;
	text: string;
};

/**
 * One line for each chosen account: "Fits <Platform> · 12/2200", or the problems of `checkPost` in one sentence run.
 * With no video the line is "Pick a video". Needs a database scope. A bad input yields no lines.
 */
export async function checkComposer(
	rawInput: CheckComposerInput,
	options: { env: Env; adapterOf?: AdapterOf },
): Promise<ComposerCheckLine[]> {
	const parsed = CheckComposerInput.safeParse(rawInput);
	if (!parsed.success) return [];
	const input = parsed.data;
	const adapterOf = options.adapterOf ?? getAdapter;
	const lines: ComposerCheckLine[] = [];
	for (const channelId of input.channelIds) {
		if (input.videoId === null) {
			lines.push({ channelId, ok: false, text: "Pick a video" });
			continue;
		}
		let channel: Awaited<ReturnType<typeof getChannel>>;
		try {
			channel = await getChannel(input.workspaceId, channelId);
		} catch (error) {
			if (!(error instanceof ChannelNotFoundError)) throw error;
			lines.push({
				channelId,
				ok: false,
				text: "This account is not connected.",
			});
			continue;
		}
		if (channel.profileId !== input.profileId) {
			lines.push({
				channelId,
				ok: false,
				text: "This account belongs to another profile.",
			});
			continue;
		}
		const result = await checkPost({
			env: options.env,
			workspaceId: input.workspaceId,
			channelId,
			videoId: input.videoId,
			caption: input.caption,
			adapterOf,
		});
		if (!result.ok) {
			lines.push({
				channelId,
				ok: false,
				text: result.problems.map((problem) => problem.message).join(" "),
			});
			continue;
		}
		const adapter = adapterOf(channel.provider, options.env);
		const limit = adapter.videoRules(channel.platform).captionMaxLength;
		const used = captionLength(adapter, channel.platform, input.caption);
		lines.push({
			channelId,
			ok: true,
			text: `Fits ${providerDisplayName(channel.platform)} · ${used}/${limit}`,
		});
	}
	return lines;
}
