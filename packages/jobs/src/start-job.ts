import { JobAlreadyExistsError, JobInvalidPayloadError } from "./errors";
import { getJobBinding, isInstanceAlreadyExists } from "./job-binding";
import { logJob } from "./job-log";
import { getJobSchema } from "./registry";
import { assertValidJobId, checkRunAt } from "./validation";

export type StartJobOptions = { id: string; runAt?: Date };

export type JobParams = { payload: unknown; runAt?: string };

/** Checks everything `startJob` checks before it calls Workflows, so a caller can fail before it writes a row. */
export function validateStart(
	type: string,
	payload: unknown,
	options: StartJobOptions,
): { binding: Workflow; runAt: string | undefined } {
	assertValidJobId(options.id);
	const parsed = getJobSchema(type).safeParse(payload);
	if (!parsed.success) {
		throw new JobInvalidPayloadError(type, parsed.error.message);
	}
	const runAt =
		options.runAt === undefined ? undefined : checkRunAt(options.runAt);
	return { binding: getJobBinding(type), runAt };
}

export async function startJob(
	type: string,
	payload: unknown,
	options: StartJobOptions,
): Promise<{ id: string }> {
	const { binding, runAt } = validateStart(type, payload, options);
	// Store the caller's input: the Workflow parses it once, so schema transforms run once.
	const params: JobParams = { payload, runAt };
	try {
		await binding.create({ id: options.id, params });
	} catch (error) {
		if (isInstanceAlreadyExists(error)) {
			throw new JobAlreadyExistsError(type, options.id, { cause: error });
		}
		throw error;
	}
	logJob("info", "job_started", options.id, { type, runAt });
	return { id: options.id };
}
