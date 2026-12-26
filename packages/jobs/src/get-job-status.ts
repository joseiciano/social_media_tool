import { getJobBinding, isInstanceNotFound } from "./job-binding";
import {
	type JobStatusResult,
	mapInstanceStatus,
	NOT_FOUND,
} from "./job-status";
import { assertValidJobId } from "./validation";

export async function getJobStatus(
	type: string,
	id: string,
): Promise<JobStatusResult> {
	assertValidJobId(id);
	const binding = getJobBinding(type);
	try {
		const instance = await binding.get(id);
		return mapInstanceStatus(await instance.status());
	} catch (error) {
		if (isInstanceNotFound(error)) return NOT_FOUND;
		throw error;
	}
}
