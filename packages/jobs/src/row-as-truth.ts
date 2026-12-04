import { cancelJob } from "./cancel-job";
import { JobInvalidIdError } from "./errors";
import { logJob } from "./job-log";
import type { JobStatusResult } from "./job-status";
import { startJob, validateStart } from "./start-job";
import { assertValidJobId } from "./validation";

type RowWrites = {
	/** Inserts the row (schedule) or updates it with the new version and time (reschedule). */
	writeRow: () => Promise<void>;
	/** Deletes the new row, or puts back the old version and time. */
	undoRow: () => Promise<void>;
};

export type ScheduleJobInput = RowWrites & {
	type: string;
	id: string;
	payload: unknown;
	runAt?: Date;
};

export type RescheduleJobInput = RowWrites & {
	type: string;
	/** The id the job was first scheduled with, before `versionedJobId`. */
	baseId: string;
	/** The new version: a non-negative integer greater than every version used with this `baseId`. */
	version: number;
	payload: unknown;
	runAt?: Date;
};

export type CancelJobInput = {
	type: string;
	/** The id of the instance to terminate. */
	id: string;
	/** Marks the row cancelled. */
	updateRow: () => Promise<void>;
};

/**
 * Instance id for one version of a job: `<baseId>-v<version>`. The old instance keeps its id, so the new one never collides.
 * Throws `JobInvalidIdError` for a version that is not a non-negative integer, or when the id is not a valid job id.
 */
export function versionedJobId(baseId: string, version: number): string {
	if (!Number.isInteger(version) || version < 0) throw new JobInvalidIdError();
	const id = `${baseId}-v${version}`;
	assertValidJobId(id);
	return id;
}

/**
 * Validate the start inputs, write the row, then start an instance.
 * Nothing is written when the inputs are invalid. If the start fails, `undoRow` runs and the start error is rethrown.
 * If `undoRow` also fails, both errors are logged with the job id and the start error is still rethrown.
 */
export async function scheduleJob(
	input: ScheduleJobInput,
): Promise<{ id: string }> {
	validateStart(input.type, input.payload, input);
	await input.writeRow();
	try {
		return await startJob(input.type, input.payload, {
			id: input.id,
			runAt: input.runAt,
		});
	} catch (startError) {
		try {
			await input.undoRow();
		} catch (undoError) {
			logJob("error", "job_undo_failed", input.id, {
				type: input.type,
				startError: describeError(startError),
				undoError: describeError(undoError),
			});
		}
		throw startError;
	}
}

/**
 * Reschedule: same steps as `scheduleJob`, with the instance id `versionedJobId(baseId, version)`.
 * Reusing a version that already has an instance throws `JobAlreadyExistsError` and undoes the row change.
 */
export async function rescheduleJob(
	input: RescheduleJobInput,
): Promise<{ id: string }> {
	const { baseId, version, ...rest } = input;
	return scheduleJob({ ...rest, id: versionedJobId(baseId, version) });
}

/** Update the row first, then terminate the instance. The instance exits at `isCurrent` even if the terminate fails. Returns `not_found` when no instance exists. */
export async function cancelScheduledJob(
	input: CancelJobInput,
): Promise<JobStatusResult> {
	await input.updateRow();
	return cancelJob(input.type, input.id);
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
