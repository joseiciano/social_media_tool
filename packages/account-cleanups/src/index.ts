import { cleanupConnections, summarizeConnections } from "@app/connections";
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
