import type {
	AdapterCtx,
	Cred,
	FreshCredentialOptions,
	PublishCtx,
} from "./contract/types";
import {
	type CredentialDeps,
	withChannelCredential,
} from "./credentials/with-channel-credential";
import { PermanentError } from "./errors";
import { ChannelNotFoundError } from "./stores/errors";
import { type VendorStepJob, vendorStep } from "./vendor-step";

/** What `bindPublishCtx` needs to hand out a current credential: the channel and how to open a DB scope. */
export type FreshCredentialSource = {
	deps: CredentialDeps;
	channelId: string;
	workspaceId: string;
	/** Opens a short DB scope for one call. The scope is closed again before the call returns. */
	inScope: <T>(fn: () => Promise<T>) => Promise<T>;
};

/**
 * The `PublishCtx` the scheduler passes to `adapter.publish`: `step` is `vendorStep` bound to the
 * job, `sleep` is the job's sleep, in seconds, and `freshCredential` (when `fresh` is given) reads
 * the credential again through `withChannelCredential`: one locked refresh, `ReconnectNeededError`
 * when the sign-in is gone. Each call opens its own short DB scope, so no scope is held across a vendor
 * call or a sleep. The credential is returned to the caller only: never logged, never stored.
 */
export function bindPublishCtx(
	adapterCtx: AdapterCtx,
	job: VendorStepJob,
	fresh?: FreshCredentialSource,
): PublishCtx {
	const ctx: PublishCtx = {
		...adapterCtx,
		step: (name, fn) => vendorStep(job, name, fn),
		sleep: (name, seconds) => job.sleep(name, `${Math.ceil(seconds)} seconds`),
	};
	if (!fresh) return ctx;
	ctx.freshCredential = async <T>(options?: FreshCredentialOptions) => {
		try {
			return await fresh.inScope(() =>
				withChannelCredential(
					fresh.deps,
					fresh.channelId,
					fresh.workspaceId,
					async (_adapter, cred) => cred as Cred<T>,
					options?.minValidityMs === undefined
						? {}
						: { minValidityMs: options.minValidityMs },
				),
			);
		} catch (error) {
			if (error instanceof ChannelNotFoundError) {
				throw new PermanentError({
					message: "The channel is gone.",
					userMessage: "The channel was removed before the post went out.",
				});
			}
			throw error;
		}
	};
	return ctx;
}

/**
 * The credential to use for the next vendor step: `ctx.freshCredential` when the context has it,
 * else the `cred` the adapter already holds. `minValidityMs` is how long the token must stay valid.
 */
export function freshCredentialOf<T>(
	ctx: PublishCtx,
	cred: Cred<T>,
	options?: FreshCredentialOptions,
): Promise<Cred<T>> {
	return ctx.freshCredential
		? ctx.freshCredential<T>(options)
		: Promise.resolve(cred);
}
