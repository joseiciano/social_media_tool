import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";

export const DEFAULT_STEP_CONFIG = {
	retries: { limit: 5, delay: "30 seconds", backoff: "exponential" },
	timeout: "10 minutes",
} as const satisfies WorkflowStepConfig;

export type JobStepOptions = Partial<WorkflowStepConfig>;

/** `step.do` with the job defaults: 5 retries, exponential backoff from 30 seconds, 10 minute timeout. */
export function jobStep<T extends Rpc.Serializable<T>>(
	step: WorkflowStep,
	name: string,
	callback: () => Promise<T>,
	overrides: JobStepOptions = {},
): Promise<T> {
	const config: WorkflowStepConfig = {
		...DEFAULT_STEP_CONFIG,
		...overrides,
		retries: { ...DEFAULT_STEP_CONFIG.retries, ...overrides.retries },
	};
	return step.do(name, config, callback);
}
