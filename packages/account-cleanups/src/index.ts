import {
	cleanupBufferPosts,
	cleanupConnections,
	summarizeBufferPosts,
	summarizeConnections,
} from "@app/connections";
import { summarizeInsights } from "@app/insights";
import { cleanupMedia, summarizeMedia } from "@app/media";
import { cleanupScheduler, summarizeScheduler } from "@app/scheduler";
import { registerAccountCleanup, summarizeProfiles } from "@app/workspace";

/**
 * The one list of account deletion entries. Both Workers import this file at startup, so both see the same list.
 * A module adds its entry here: `name` and `summarize`, plus `phase` and `cleanup` when it holds vendor or storage state.
 */
registerAccountCleanup({ name: "profiles", summarize: summarizeProfiles });
registerAccountCleanup({
	name: "connections",
	phase: "revoke",
	summarize: (workspaceId) => summarizeConnections(workspaceId),
	cleanup: (workspaceId) => cleanupConnections(workspaceId),
});
registerAccountCleanup({
	name: "media",
	phase: "storage",
	summarize: (workspaceId) => summarizeMedia(workspaceId),
	cleanup: (workspaceId) => cleanupMedia(workspaceId),
});
registerAccountCleanup({
	name: "scheduler",
	phase: "stop",
	summarize: (workspaceId) => summarizeScheduler(workspaceId),
	cleanup: (workspaceId) => cleanupScheduler(workspaceId),
});
registerAccountCleanup({
	name: "buffer-posts",
	phase: "vendor",
	summarize: (workspaceId) => summarizeBufferPosts(workspaceId),
	cleanup: (workspaceId) => cleanupBufferPosts(workspaceId),
});
registerAccountCleanup({
	name: "insights",
	summarize: (workspaceId) => summarizeInsights(workspaceId),
});
