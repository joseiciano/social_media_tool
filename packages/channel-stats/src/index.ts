import { lastSyncByChannel } from "@app/insights/registrations";
import { queuedPostsByChannel } from "@app/scheduler/registrations";
import { registerChannelStats } from "./registry";

export {
	type ChannelStats,
	type ChannelStatsSource,
	clearChannelStats,
	DEFAULT_LAST_SYNC,
	DEFAULT_QUEUED_POSTS,
	getChannelStats,
	hasQueuedPostsSource,
	registerChannelStats,
} from "./registry";

/**
 * The one list of channel stats sources. The Web Worker imports this file at startup.
 * The scheduler and insights each add one `registerChannelStats({ name, queuedPosts?, lastSync? })` line here.
 * A card with no value from any source shows "0 queued" and "Not synced yet".
 */

registerChannelStats({ name: "scheduler", queuedPosts: queuedPostsByChannel });
registerChannelStats({ name: "insights", lastSync: lastSyncByChannel });
