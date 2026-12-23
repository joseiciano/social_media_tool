type MetricsLogFields = {
	workspaceId: string;
	channelId: string;
	postId?: string;
	sampleKey?: string;
	platform: string;
	attempt: number;
	jobId?: string;
	reason?: string;
};

/**
 * One structured line per reading outcome. Fields are ids, the platform name, the attempt and a
 * reason code only: never a token, a caption or a vendor body.
 */
export function logMetricsEvent(
	msg:
		| "metrics_read_done"
		| "metrics_read_no_data"
		| "metrics_read_blocked"
		| "metrics_read_skipped"
		| "metrics_read_lost_race",
	fields: MetricsLogFields,
): void {
	console.log(JSON.stringify({ level: "info", msg, ...fields }));
}

type SweepLogFields = {
	workspaceId?: string;
	channelId?: string;
	postId?: string;
	sampleKey?: string;
	platform?: string;
	workspaces?: number;
	channelPlans?: number;
	postRows?: number;
	failedStarts?: number;
	failedWorkspaces?: number;
	restarted?: number;
	tooLate?: number;
	attempt?: number;
	reason?: string;
	error?: string;
};

/** One structured line per sweep event. Ids, counts and the platform name only: never a token or a caption. */
export function logSweepEvent(
	msg:
		| "metrics_planned"
		| "metrics_restarted"
		| "metrics_too_late"
		| "metrics_sweep"
		| "metrics_sweep_workspace_failed"
		| "metrics_start_failed",
	fields: SweepLogFields,
	level: "info" | "error" = "info",
): void {
	const line = JSON.stringify({ level, msg, ...fields });
	if (level === "error") console.error(line);
	else console.log(line);
}
