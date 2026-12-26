import {
	JobBindingMissingError,
	JobInvalidIdError,
	JobRunAtInvalidError,
	JobRunAtTooFarError,
} from "./errors";

const ID_PATTERN = /^[a-zA-Z0-9_][a-zA-Z0-9-_]*$/;
const MAX_ID_LENGTH = 100;
const MAX_RUN_AT_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

export function assertValidJobId(id: string): void {
	if (id.length > MAX_ID_LENGTH || !ID_PATTERN.test(id)) {
		throw new JobInvalidIdError();
	}
}

/** Returns the ISO string stored in the instance params. A time in the past is allowed: its sleep ends at once. */
export function checkRunAt(runAt: Date, now: Date = new Date()): string {
	if (!(runAt instanceof Date) || Number.isNaN(runAt.getTime())) {
		throw new JobRunAtInvalidError();
	}
	if (runAt.getTime() - now.getTime() > MAX_RUN_AT_AHEAD_MS) {
		throw new JobRunAtTooFarError();
	}
	return runAt.toISOString();
}

export function bindingNameForType(type: string): string {
	return `${type.replace(/-/g, "_").toUpperCase()}_WORKFLOW`;
}

export function resolveWorkflowBinding(
	bindings: Record<string, unknown>,
	type: string,
): Workflow {
	const name = bindingNameForType(type);
	const binding = bindings[name];
	if (!binding) throw new JobBindingMissingError(type, name);
	return binding as Workflow;
}
