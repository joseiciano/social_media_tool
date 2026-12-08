import { getChannelStats, hasQueuedPostsSource } from "@app/channel-stats";
import {
	type ChannelRef,
	listChannelHealth,
	listChannels,
	listProviders,
	type PlatformId,
	type ProviderId,
} from "@app/connections";
import { listProfiles } from "@app/workspace";
import { ALL_PROFILES } from "./lib/search-schema";

export type ChannelCardData = {
	id: string;
	profileId: string;
	platform: PlatformId;
	handle: string;
	status: ChannelRef["status"];
	statusReason: string | null;
	publishVia: ChannelRef["publishVia"];
	queuedPosts: number;
	/** Ready-to-show text, "Not synced yet" until insights registers. */
	lastSync: string;
	/** ISO time the access token stops working, or null when the provider has none. */
	accessExpiresAt: string | null;
};

export type ConnectableProvider = {
	id: ProviderId;
	displayName: string;
	platforms: PlatformId[];
	configured: boolean;
};

export type BufferUsage = { used: number; limit: number };

export type ChannelsPageData = {
	channels: ChannelCardData[];
	providers: ConnectableProvider[];
	/** "Buffer: N of M channels used". Null until a Buffer adapter exists (ticket 12). */
	buffer: BufferUsage | null;
	/** False until the scheduler registers queued posts: texts then leave out the post count. */
	showQueuedPosts: boolean;
};

/**
 * The data for the Channels page: the workspace's channels (one profile or all), their stats from
 * the registry and the providers this server knows. A profile id the workspace does not have is
 * ignored, like the app shell does, and shows all channels.
 */
export async function buildChannelsPage(input: {
	env: Env;
	workspaceId: string;
	profile: string | undefined;
}): Promise<ChannelsPageData> {
	const { env, workspaceId } = input;
	let wanted: string | undefined;
	if (input.profile && input.profile !== ALL_PROFILES) {
		const profiles = await listProfiles(workspaceId);
		if (profiles.some((profile) => profile.id === input.profile)) {
			wanted = input.profile;
		}
	}
	const scope = wanted ? { profileId: wanted } : {};
	const channels = await listChannels(workspaceId, scope);
	const health = new Map(
		(await listChannelHealth(workspaceId, scope)).map((entry) => [
			entry.channelId,
			entry,
		]),
	);
	const stats = await getChannelStats(
		workspaceId,
		channels.map((channel) => channel.id),
	);
	return {
		channels: channels.flatMap((channel): ChannelCardData[] => {
			if (!channel.profileId) return [];
			const credential = health.get(channel.id);
			const stat = stats.get(channel.id);
			return [
				{
					id: channel.id,
					profileId: channel.profileId,
					platform: channel.platform,
					handle: channel.handle,
					status: channel.status,
					statusReason: credential?.statusReason ?? null,
					publishVia: channel.publishVia,
					queuedPosts: stat?.queuedPosts ?? 0,
					lastSync: stat?.lastSync ?? "Not synced yet",
					accessExpiresAt: credential?.accessExpiresAt?.toISOString() ?? null,
				},
			];
		}),
		providers: listProviders(env),
		buffer: null,
		showQueuedPosts: hasQueuedPostsSource(),
	};
}
