export type JobStatus =
	| "queued"
	| "sleeping"
	| "running"
	| "paused"
	| "complete"
	| "errored"
	| "terminated"
	| "unknown"
	| "not_found";

export type JobStatusResult = { status: JobStatus; error: string | null };

const STATUS_MAP: Record<InstanceStatus["status"], JobStatus> = {
	queued: "queued",
	waiting: "sleeping",
	running: "running",
	rollingBack: "running",
	paused: "paused",
	waitingForPause: "paused",
	complete: "complete",
	errored: "errored",
	terminated: "terminated",
	unknown: "unknown",
};

export const NOT_FOUND: JobStatusResult = { status: "not_found", error: null };

export function mapInstanceStatus(status: InstanceStatus): JobStatusResult {
	const mapped = STATUS_MAP[status.status] ?? "unknown";
	return { status: mapped, error: status.error?.message ?? null };
}

export function isFinishedStatus(status: JobStatus): boolean {
	return (
		status === "complete" || status === "errored" || status === "terminated"
	);
}
