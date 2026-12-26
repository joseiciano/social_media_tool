import {
	type AdapterCtx,
	ChannelNotFoundError,
	type ChannelRef,
	type Cred,
	createKeyRing,
	type getAdapter,
	PermanentError,
	type ProviderAdapter,
	ReconnectNeededError,
	RetryableError,
	vendorStep,
	withChannelCredential,
} from "@app/connections";
import { type DbConfig, withStepDb } from "@app/db";
import type { JobContext } from "@app/jobs";
import { SKIP_WAIT_SECONDS } from "./sync-plan";

export type SkipReason = "long_wait" | "rejected" | "unavailable";
/** Why a row waits for the sweep: the sign-in ended, or the account posts through Buffer. */
export type BlockReason = "reconnect_needed" | "buffer";

/** What one reading ended as. `value` is plain data from the adapter call. */
export type ReadOutcome<T> =
	| { kind: "value"; value: T }
	| { kind: "stale" }
	| { kind: "blocked"; reason: BlockReason }
	| { kind: "skipped"; reason: SkipReason };

/** The step result: a vendor wait over `SKIP_WAIT_SECONDS` is a value, so `vendorStep` never sleeps on it. */
type StepResult<T> =
	| { kind: "value"; value: T }
	| { kind: "stale" }
	| { kind: "long_wait" };

export type MetricsCall<T> = (
	adapter: ProviderAdapter,
	cred: Cred<unknown>,
	channel: ChannelRef,
	ctx: AdapterCtx,
) => Promise<T>;

type ReadInput<T> = {
	job: JobContext;
	workspaceId: string;
	channelId: string;
	/** Step name; each attempt after a sleep is a new step named by `vendorStep`. */
	step: string;
	/** Runs at the start of every attempt: false returns `stale` with no vendor call. */
	isCurrent: () => Promise<boolean>;
	adapterOf: typeof getAdapter;
	call: MetricsCall<T>;
};

async function keyRingOf(env: Env) {
	const previous = (env as Env & { TOKEN_ENCRYPTION_KEY_PREVIOUS?: string })
		.TOKEN_ENCRYPTION_KEY_PREVIOUS;
	return createKeyRing({
		current: env.TOKEN_ENCRYPTION_KEY,
		...(previous ? { previous } : {}),
	});
}

/**
 * One metrics read: `withChannelCredential` inside `vendorStep`, one adapter call per step, each
 * step in its own DB scope. A wait over a day is caught in the step and returned as a value, so the
 * job never sleeps for weeks; shorter waits follow `vendorStep`. The `fn` calls `adapterOf`, because
 * `withChannelCredential` picks its own adapter. The outcome is mapped here, so a caller sees a
 * value, a stale row, a blocked account or a skipped reading, and never a thrown vendor error.
 */
export async function readMetrics<T extends Rpc.Serializable<T>>(
	input: ReadInput<T>,
): Promise<ReadOutcome<T>> {
	const { job, workspaceId, channelId } = input;
	const db: DbConfig = {
		connectionString: job.env.DATABASE_URL,
		wsProxy: job.env.DB_WS_PROXY,
	};
	const keyRing = await keyRingOf(job.env);
	const deps = { env: job.env, keyRing, jobId: job.jobId };
	try {
		const result = await vendorStep<StepResult<T>>(job, input.step, () =>
			withStepDb(db, async (): Promise<StepResult<T>> => {
				if (!(await input.isCurrent())) return { kind: "stale" };
				try {
					const value = await withChannelCredential(
						deps,
						channelId,
						workspaceId,
						(_adapter, cred, channel, ctx) =>
							input.call(
								input.adapterOf(channel.provider, job.env),
								cred,
								channel,
								ctx,
							),
					);
					return { kind: "value", value };
				} catch (error) {
					if (
						error instanceof RetryableError &&
						error.retryAfterSeconds !== undefined &&
						error.retryAfterSeconds > SKIP_WAIT_SECONDS
					) {
						return { kind: "long_wait" };
					}
					throw error;
				}
			}),
		);
		if (result.kind === "long_wait") {
			return { kind: "skipped", reason: "long_wait" };
		}
		return result;
	} catch (error) {
		return outcomeOfError(error);
	}
}

function outcomeOfError(error: unknown): ReadOutcome<never> {
	if (error instanceof ChannelNotFoundError) return { kind: "stale" };
	if (error instanceof ReconnectNeededError) {
		return { kind: "blocked", reason: "reconnect_needed" };
	}
	if (error instanceof PermanentError) {
		return { kind: "skipped", reason: "rejected" };
	}
	return { kind: "skipped", reason: "unavailable" };
}
