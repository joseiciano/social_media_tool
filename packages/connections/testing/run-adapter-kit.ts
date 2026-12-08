import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ProviderAdapter } from "../src/contract/adapter";
import type {
	ChannelRef,
	Cred,
	PublishCtx,
	PublishInput,
} from "../src/contract/types";
import {
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../src/errors";

export type VendorFailure =
	| "network"
	| "unauthorized"
	| "rate_limited"
	| "server_error"
	| "client_error";

/** What the provider's fake vendor must do for one call. */
export type VendorScenario =
	| { kind: "ok" }
	| {
			kind: VendorFailure;
			/** The adapter method under test, for example `publish` or `refresh`. */
			operation: string;
			/** True for a create or delete: the request may have reached the vendor. */
			creates: boolean;
	  };

export type KitCase = { name: string; run: () => Promise<void> };

export type AdapterKitOptions<S extends z.ZodType> = {
	/** Returns the context for one scenario. Every vendor call goes through `ctx.fetch`; script it here. */
	vendor: (scenario: VendorScenario) => Promise<PublishCtx> | PublishCtx;
	/** A stored credential the adapter accepts. `secret` must pass `secretSchema`. */
	cred: Cred<z.infer<S>>;
	channel: ChannelRef;
	publishInput: PublishInput;
	/** Methods to leave out of the error mapping cases because the vendor has no failure to script. */
	skipErrorMapping?: readonly string[];
};

type Operation = {
	name: string;
	creates: boolean;
	run: (ctx: PublishCtx) => Promise<unknown>;
};

function operationsOf<S extends z.ZodType>(
	adapter: ProviderAdapter<S>,
	options: AdapterKitOptions<S>,
): Operation[] {
	const { cred, channel, publishInput } = options;
	const operations: Operation[] = [
		{
			name: "listAccounts",
			creates: false,
			run: (ctx) => adapter.listAccounts(ctx, cred, channel.platform),
		},
		{
			name: "publish",
			creates: true,
			run: (ctx) => adapter.publish(ctx, publishInput, cred),
		},
	];
	const { refresh, revoke, deletePost, fetchPostMetrics, fetchAccountMetrics } =
		adapter;
	if (adapter.capabilities.refresh && refresh) {
		operations.push({
			name: "refresh",
			creates: false,
			run: (ctx) => refresh.call(adapter, ctx, cred),
		});
	}
	if (adapter.capabilities.revoke && revoke) {
		operations.push({
			name: "revoke",
			creates: true,
			run: (ctx) => revoke.call(adapter, ctx, cred),
		});
	}
	if (adapter.capabilities.deletePost && deletePost) {
		operations.push({
			name: "deletePost",
			creates: true,
			run: (ctx) => deletePost.call(adapter, ctx, cred, channel, "post-1"),
		});
	}
	if (adapter.capabilities.metrics && fetchPostMetrics) {
		operations.push({
			name: "fetchPostMetrics",
			creates: false,
			run: (ctx) => fetchPostMetrics.call(adapter, ctx, cred, channel, ["p1"]),
		});
	}
	if (adapter.capabilities.metrics && fetchAccountMetrics) {
		operations.push({
			name: "fetchAccountMetrics",
			creates: false,
			run: (ctx) => fetchAccountMetrics.call(adapter, ctx, cred, channel),
		});
	}
	return operations;
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	return undefined;
}

const ExpectedError = {
	network: (creates: boolean) =>
		creates ? [UnknownOutcomeError] : [RetryableError],
	unauthorized: () => [ReconnectNeededError],
	rate_limited: () => [RetryableError],
	server_error: (creates: boolean) =>
		creates ? [RetryableError, UnknownOutcomeError] : [RetryableError],
	client_error: () => [PermanentError],
} as const;

function secretStrings(value: unknown): string[] {
	if (typeof value === "string") return value.length > 0 ? [value] : [];
	if (Array.isArray(value)) return value.flatMap(secretStrings);
	if (typeof value === "object" && value !== null) {
		return Object.values(value).flatMap(secretStrings);
	}
	return [];
}

function expectNoSecret(error: unknown, secret: unknown): void {
	if (!(error instanceof Error)) return;
	const texts = [error.message];
	if (error instanceof PermanentError) texts.push(error.userMessage);
	const leaked = secretStrings(secret).some((value) =>
		texts.some((text) => text.includes(value)),
	);
	expect(
		leaked,
		`${error.name} message contains a credential secret value`,
	).toBe(false);
}

function expectMapped(
	error: unknown,
	failure: VendorFailure,
	creates: boolean,
): void {
	const allowed: readonly (abstract new (...args: never[]) => Error)[] =
		ExpectedError[failure](creates);
	expect(
		allowed.some((type) => error instanceof type),
		`${failure} on a ${creates ? "create" : "read"} threw ${
			error instanceof Error ? `${error.name}` : String(error)
		}; expected ${allowed.map((type) => type.name).join(" or ")}`,
	).toBe(true);
	if (failure === "rate_limited") {
		expect(
			error instanceof RetryableError &&
				typeof error.retryAfterSeconds === "number",
			"a 429 must carry retryAfterSeconds",
		).toBe(true);
	}
}

const FAILURES: VendorFailure[] = [
	"network",
	"unauthorized",
	"rate_limited",
	"server_error",
	"client_error",
];

const CandidateShape = z.object({
	platform: z.string().min(1).nullable(),
	externalAccountId: z.string().min(1),
	vendorChannelId: z.string().min(1),
	handle: z.string().min(1),
	displayName: z.string().min(1),
	disabledReason: z.string().optional(),
});

const RATIO = /^\d+:\d+$/;

/** The cases of the kit, as plain functions. `runAdapterKit` registers them; a test can also call them. */
export function adapterKitCases<S extends z.ZodType>(
	adapter: ProviderAdapter<S>,
	options: AdapterKitOptions<S>,
): KitCase[] {
	const cases: KitCase[] = [];
	const { cred, channel } = options;
	const skip = new Set(options.skipErrorMapping ?? []);

	for (const operation of operationsOf(adapter, options)) {
		if (skip.has(operation.name)) continue;
		for (const failure of FAILURES) {
			cases.push({
				name: `maps ${failure} on ${operation.name} (${operation.creates ? "create" : "read"})`,
				run: async () => {
					const ctx = await options.vendor({
						kind: failure,
						operation: operation.name,
						creates: operation.creates,
					});
					const error = await failureOf(() => operation.run(ctx));
					expectNoSecret(error, cred.secret);
					expectMapped(error, failure, operation.creates);
				},
			});
		}
	}

	cases.push({
		name: "publish returns an externalPostId",
		run: async () => {
			const ctx = await options.vendor({ kind: "ok" });
			const result = await adapter.publish(ctx, options.publishInput, cred);
			expect(typeof result.externalPostId).toBe("string");
			expect(result.externalPostId.length).toBeGreaterThan(0);
		},
	});

	const { refresh, revoke } = adapter;
	if (adapter.capabilities.refresh && refresh) {
		cases.push({
			name: "refresh returns a secret that parses with secretSchema",
			run: async () => {
				const ctx = await options.vendor({ kind: "ok" });
				const refreshed = await refresh.call(adapter, ctx, cred);
				expect(adapter.secretSchema.safeParse(refreshed.secret).success).toBe(
					true,
				);
			},
		});
	}
	if (adapter.capabilities.revoke && revoke) {
		cases.push({
			name: "revoke resolves",
			run: async () => {
				const ctx = await options.vendor({ kind: "ok" });
				await expect(revoke.call(adapter, ctx, cred)).resolves.not.toThrow();
			},
		});
	}

	cases.push({
		name: "beginAuthorization returns a url and pending",
		run: async () => {
			const ctx = await options.vendor({ kind: "ok" });
			const result = await adapter.beginAuthorization(ctx, {
				redirectUri: `https://app.example/connect/${adapter.id}/callback`,
				state: "state-1",
			});
			expect(() => new URL(result.url)).not.toThrow();
			expect(result).toHaveProperty("pending");
		},
	});

	cases.push({
		name: "completeAuthorization throws a typed error on access_denied",
		run: async () => {
			const ctx = await options.vendor({ kind: "ok" });
			const error = await failureOf(() =>
				adapter.completeAuthorization(ctx, {
					redirectUri: `https://app.example/connect/${adapter.id}/callback`,
					params: new URLSearchParams({ error: "access_denied" }),
					pending: null,
				}),
			);
			expect(
				isTypedError(error),
				"access_denied must throw a typed error",
			).toBe(true);
			expectNoSecret(error, cred.secret);
		},
	});

	cases.push({
		name: "round trips secretSchema through JSON",
		run: async () => {
			const wire = JSON.parse(JSON.stringify(cred.secret));
			expect(adapter.secretSchema.parse(wire)).toEqual(cred.secret);
			expect(adapter.secretSchema.safeParse({}).success).toBe(false);
		},
	});

	cases.push({
		name: "listAccounts returns well-formed candidates",
		run: async () => {
			const ctx = await options.vendor({ kind: "ok" });
			const accounts = await adapter.listAccounts(ctx, cred, channel.platform);
			expect(accounts.length).toBeGreaterThan(0);
			for (const account of accounts) {
				expect(CandidateShape.safeParse(account).success).toBe(true);
				if (account.platform !== null) {
					expect(adapter.platforms).toContain(account.platform);
				}
			}
			const ids = accounts.map((account) => account.externalAccountId);
			expect(new Set(ids).size).toBe(ids.length);
		},
	});

	cases.push({
		name: "videoRules is consistent for every platform",
		run: async () => {
			for (const platform of adapter.platforms) {
				const rules = adapter.videoRules(platform);
				expect(rules.containers.length).toBeGreaterThan(0);
				expect(rules.minDurationSeconds).toBeGreaterThanOrEqual(0);
				expect(rules.maxDurationSeconds).toBeGreaterThanOrEqual(
					rules.minDurationSeconds,
				);
				expect(rules.maxFileSizeBytes).toBeGreaterThan(0);
				expect(rules.captionMaxLength).toBeGreaterThan(0);
				for (const ratio of rules.aspectRatios) {
					expect(ratio).toMatch(RATIO);
				}
				if (rules.sizeRange) {
					expect(rules.sizeRange.maxWidth).toBeGreaterThanOrEqual(
						rules.sizeRange.minWidth,
					);
					expect(rules.sizeRange.maxHeight).toBeGreaterThanOrEqual(
						rules.sizeRange.minHeight,
					);
				}
			}
		},
	});

	cases.push({
		name: "postOptionsSchema agrees with describePostOptions",
		run: async () => {
			const ctx = await options.vendor({ kind: "ok" });
			const schema = adapter.postOptionsSchema(channel.platform);
			const fields = await adapter.describePostOptions(ctx, channel, cred);
			const ids = fields.map((field) => field.id);
			expect(new Set(ids).size).toBe(ids.length);

			const valid: Record<string, unknown> = {};
			for (const field of fields) {
				if (field.type === "select") {
					const choice = field.choices.find((entry) => !entry.disabled);
					valid[field.id] = field.default ?? choice?.value;
				} else if (field.type === "boolean")
					valid[field.id] = field.default ?? false;
				else if (field.type === "text") valid[field.id] = field.default ?? "x";
			}
			expect(schema.safeParse(valid).success, "defaults must parse").toBe(true);

			for (const field of fields) {
				if (field.type === "select") {
					for (const choice of field.choices.filter(
						(entry) => !entry.disabled,
					)) {
						expect(
							schema.safeParse({ ...valid, [field.id]: choice.value }).success,
							`choice ${choice.value} of ${field.id} must parse`,
						).toBe(true);
					}
					expect(
						schema.safeParse({ ...valid, [field.id]: "\u0000not-a-choice" })
							.success,
						`${field.id} must reject a value outside its choices`,
					).toBe(false);
				}
				if (
					field.required &&
					field.type !== "notice" &&
					field.default === undefined
				) {
					const { [field.id]: _omitted, ...rest } = valid;
					expect(
						schema.safeParse(rest).success,
						`required ${field.id} must be needed`,
					).toBe(false);
				}
			}
		},
	});

	return cases;
}

/** Registers the kit's cases with Vitest. A provider module calls this once with its adapter. */
export function runAdapterKit<S extends z.ZodType>(
	adapter: ProviderAdapter<S>,
	options: AdapterKitOptions<S>,
): void {
	describe(`adapter kit: ${adapter.id}`, () => {
		for (const kitCase of adapterKitCases(adapter, options)) {
			it(kitCase.name, kitCase.run);
		}
	});
}

/** A ready fake `fetch` for the five failures, for adapters that call vendors through `ctx.fetch`. */
export function failingFetch(failure: VendorFailure): typeof fetch {
	return (async () => {
		switch (failure) {
			case "network":
				throw new TypeError("fetch failed");
			case "unauthorized":
				return new Response("{}", { status: 401 });
			case "rate_limited":
				return new Response("{}", {
					status: 429,
					headers: { "retry-after": "7" },
				});
			case "server_error":
				return new Response("{}", { status: 503 });
			case "client_error":
				return new Response("{}", { status: 400 });
		}
	}) as typeof fetch;
}
