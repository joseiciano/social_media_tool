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
