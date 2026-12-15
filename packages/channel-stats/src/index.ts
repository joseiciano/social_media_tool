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
 * The scheduler and insights add one `registerChannelStats({ name, queuedPosts?, lastSync? })` line here.
 * Until they do, every card shows "0 queued" and "Not synced yet".
 */

registerChannelStats({ name: "scheduler", queuedPosts: queuedPostsByChannel });
