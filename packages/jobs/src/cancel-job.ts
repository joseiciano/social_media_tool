import { getJobBinding, isInstanceNotFound } from "./job-binding";
import { logJob } from "./job-log";
import {
	isFinishedStatus,
	type JobStatusResult,
	mapInstanceStatus,
	NOT_FOUND,
} from "./job-status";
import { assertValidJobId } from "./validation";

/** Cleanup only: the caller updates its row first. A failed terminate is logged and ignored. */
export async function cancelJob(
	type: string,
	id: string,
): Promise<JobStatusResult> {
	assertValidJobId(id);
	const binding = getJobBinding(type);
	try {
		const instance = await binding.get(id);
		const before = mapInstanceStatus(await instance.status());
		if (isFinishedStatus(before.status)) return before;
		try {
			await instance.terminate();
			logJob("info", "job_cancelled", id, { type });
		} catch (error) {
			logJob("warn", "job_terminate_failed", id, {
				type,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		return mapInstanceStatus(await instance.status());
	} catch (error) {
		if (isInstanceNotFound(error)) return NOT_FOUND;
		throw error;
	}
}
