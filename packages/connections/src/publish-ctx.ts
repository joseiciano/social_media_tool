import type { AdapterCtx, PublishCtx } from "./contract/types";
import { type VendorStepJob, vendorStep } from "./vendor-step";

/**
 * The `PublishCtx` the scheduler passes to `adapter.publish`: `step` is `vendorStep` bound to the
 * job, and `sleep` is the job's sleep, in seconds.
 */
export function bindPublishCtx(
	adapterCtx: AdapterCtx,
	job: VendorStepJob,
): PublishCtx {
	return {
		...adapterCtx,
		step: (name, fn) => vendorStep(job, name, fn),
		sleep: (name, seconds) => job.sleep(name, `${Math.ceil(seconds)} seconds`),
	};
}
