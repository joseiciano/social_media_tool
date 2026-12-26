export const DEFAULT_QUEUED_POSTS = 0;
export const DEFAULT_LAST_SYNC = "Not synced yet";

/** The numbers a channel card shows. */
export type ChannelStats = {
	queuedPosts: number;
	/** Ready-to-show text, for example "Synced 2 hours ago". */
	lastSync: string;
};

type PerChannel<T> = (
	workspaceId: string,
	channelIds: string[],
) => Promise<Map<string, T>>;

export type ChannelStatsSource = {
	name: string;
	/** The queued posts for each channel. A channel left out of the map has the default. */
	queuedPosts?: PerChannel<number>;
	/** The last sync text for each channel. A channel left out of the map has the default. */
	lastSync?: PerChannel<string>;
};

const sources = new Map<string, ChannelStatsSource>();

/** A module adds its numbers here at startup. A second call with the same name replaces the first. */
export function registerChannelStats(source: ChannelStatsSource): void {
	sources.set(source.name, source);
}

/** Test helper: forget every registered source. */
export function clearChannelStats(): void {
	sources.clear();
}

/** Whether any module reports queued posts. Without one, the post count stays out of texts. */
export function hasQueuedPostsSource(): boolean {
	for (const source of sources.values()) if (source.queuedPosts) return true;
	return false;
}

/**
 * The stats for each channel id: registered values, else "0 queued" and "Not synced yet".
 * A source that throws is skipped, so one broken module does not empty the page.
 */
export async function getChannelStats(
	workspaceId: string,
	channelIds: string[],
): Promise<Map<string, ChannelStats>> {
	const result = new Map<string, ChannelStats>();
	for (const id of channelIds) {
		result.set(id, {
			queuedPosts: DEFAULT_QUEUED_POSTS,
			lastSync: DEFAULT_LAST_SYNC,
		});
	}
	if (channelIds.length === 0) return result;
	for (const source of sources.values()) {
		if (source.queuedPosts) {
			const values = await settle(source.queuedPosts(workspaceId, channelIds));
			for (const id of channelIds) {
				const value = values?.get(id);
				const current = result.get(id);
				if (value !== undefined && current) current.queuedPosts = value;
			}
		}
		if (source.lastSync) {
			const values = await settle(source.lastSync(workspaceId, channelIds));
			for (const id of channelIds) {
				const value = values?.get(id);
				const current = result.get(id);
				if (value !== undefined && current) current.lastSync = value;
			}
		}
	}
	return result;
}

async function settle<T>(pending: Promise<T>): Promise<T | null> {
	try {
		return await pending;
	} catch {
		return null;
	}
}
