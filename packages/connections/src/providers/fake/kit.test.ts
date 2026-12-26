import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	type AdapterKitOptions,
	adapterKitCases,
	runAdapterKit,
	type VendorScenario,
} from "../../../testing";
import type { ProviderAdapter } from "../../contract/adapter";
import type { Cred } from "../../contract/types";
import { PermanentError, UnknownOutcomeError } from "../../errors";
import { fakeAdapter } from "./adapter";
import { type FakeFaultResult, setFakeFaults } from "./faults";
import {
	devEnv,
	fakeChannel,
	fakeCred,
	fakeCtx,
	fakePublishInput,
} from "./test-support";
import type { FakeSecret } from "./tokens";

const FAULT_OF: Record<string, "refresh" | "publish" | "revoke" | "metrics"> = {
	refresh: "refresh",
	publish: "publish",
	revoke: "revoke",
	fetchPostMetrics: "metrics",
	fetchAccountMetrics: "metrics",
};

function resultOf(
	scenario: Exclude<VendorScenario, { kind: "ok" }>,
): FakeFaultResult {
	switch (scenario.kind) {
		case "network":
		case "server_error":
			return scenario.creates ? "unknown_outcome" : "retryable";
		case "unauthorized":
			return "reconnect";
		case "rate_limited":
			return "retryable";
		case "client_error":
			return "permanent";
	}
}

function memoryKv(): KVNamespace {
	const store = new Map<string, string>();
	return {
		get: async (key: string) => store.get(key) ?? null,
		put: async (key: string, value: string) => {
			store.set(key, value);
		},
		delete: async (key: string) => {
			store.delete(key);
		},
		list: async ({ prefix = "" }: { prefix?: string } = {}) => ({
			keys: [...store.keys()]
				.filter((name) => name.startsWith(prefix))
				.map((name) => ({ name })),
			list_complete: true,
		}),
	} as unknown as KVNamespace;
}

const kitEnv: Env = { ...devEnv, HEARTBEAT_KV: memoryKv() };

function rotateRefreshToken(secret: { refreshToken: string }) {
	secret.refreshToken = `fake-rt-${crypto.randomUUID()}`;
}

/** The Fake vendor is in-process, so a failure is scripted through its fault switch. */
const options: AdapterKitOptions<typeof fakeAdapter.secretSchema> = {
	vendor: async (scenario) => {
		rotateRefreshToken(options.cred.secret);
		if (scenario.kind !== "ok") {
			const call = FAULT_OF[scenario.operation];
			if (call) {
				await setFakeFaults(kitEnv, { [call]: resultOf(scenario) });
			}
		}
		return fakeCtx({ env: kitEnv });
	},
	cred: fakeCred(),
	channel: fakeChannel,
	publishInput: fakePublishInput(),
	skipErrorMapping: ["listAccounts"],
};

runAdapterKit(fakeAdapter, options);

describe("adapter kit catches a broken adapter", () => {
	const brokenPublish = {
		...fakeAdapter,
		publish: async () => {
			throw new TypeError("fetch failed");
		},
	} satisfies ProviderAdapter<typeof fakeAdapter.secretSchema>;

	async function failedNames(
		adapter: ProviderAdapter<typeof fakeAdapter.secretSchema>,
	) {
		const failed: string[] = [];
		for (const kitCase of adapterKitCases(adapter, options)) {
			try {
				await kitCase.run();
			} catch {
				failed.push(kitCase.name);
			}
		}
		return failed;
	}

	it("fails when a raw TypeError escapes a create", async () => {
		const failed = await failedNames(brokenPublish);
		expect(failed.length).toBeGreaterThan(0);
		expect(failed.every((name) => name.includes("publish"))).toBe(true);
		expect(failed).toContain("maps network on publish (create)");
	});

	it("fails when a 401 is mapped to a permanent error", async () => {
		const wrongMapping = {
			...fakeAdapter,
			revoke: async () => {
				throw new PermanentError({ message: "m", userMessage: "u" });
			},
		} satisfies ProviderAdapter<typeof fakeAdapter.secretSchema>;
		expect(await failedNames(wrongMapping)).toContain(
			"maps unauthorized on revoke (create)",
		);
	});

	it("fails when the secret schema accepts anything", async () => {
		const looseSecret = {
			...fakeAdapter,
			secretSchema: z.looseObject({}),
		} as unknown as ProviderAdapter<typeof fakeAdapter.secretSchema>;
		expect(await failedNames(looseSecret)).toContain(
			"round trips secretSchema through JSON",
		);
	});

	it("fails when postOptionsSchema accepts a value outside the choices", async () => {
		const looseOptions = {
			...fakeAdapter,
			postOptionsSchema: () =>
				z.object({ visibility: z.string().default("public") }),
		} as unknown as ProviderAdapter<typeof fakeAdapter.secretSchema>;
		expect(await failedNames(looseOptions)).toContain(
			"postOptionsSchema agrees with describePostOptions",
		);
	});

	it("fails when video rules have a minimum above the maximum", async () => {
		const badRules = {
			...fakeAdapter,
			videoRules: () => ({
				...fakeAdapter.videoRules("fake"),
				minDurationSeconds: 100,
				maxDurationSeconds: 1,
			}),
		} as unknown as ProviderAdapter<typeof fakeAdapter.secretSchema>;
		expect(await failedNames(badRules)).toContain(
			"videoRules is consistent for every platform",
		);
	});

	type Broken = ProviderAdapter<typeof fakeAdapter.secretSchema>;

	it("fails when publish returns an empty externalPostId", async () => {
		const adapter = {
			...fakeAdapter,
			publish: async () => ({ externalPostId: "", url: null }),
		} as unknown as Broken;
		expect(await failedNames(adapter)).toContain(
			"publish returns an externalPostId",
		);
	});

	it("fails when refresh returns a secret the schema rejects", async () => {
		const adapter = {
			...fakeAdapter,
			refresh: async () => ({
				secret: {},
				accessExpiresAt: null,
				refreshExpiresAt: null,
			}),
		} as unknown as Broken;
		expect(await failedNames(adapter)).toContain(
			"refresh returns a secret that parses with secretSchema",
		);
	});

	it("fails when revoke rejects on a good vendor answer", async () => {
		const adapter = {
			...fakeAdapter,
			revoke: async () => {
				throw new PermanentError({ message: "m", userMessage: "u" });
			},
		} as unknown as Broken;
		expect(await failedNames(adapter)).toContain("revoke resolves");
	});

	it("fails when an error message contains a secret value", async () => {
		const adapter = {
			...fakeAdapter,
			publish: async (
				_ctx: unknown,
				_input: unknown,
				cred: Cred<FakeSecret>,
			) => {
				throw new UnknownOutcomeError({
					message: `publish failed for ${cred.secret.accessToken}`,
				});
			},
		} as unknown as Broken;
		expect(await failedNames(adapter)).toContain(
			"maps network on publish (create)",
		);
	});

	it("fails when beginAuthorization returns no valid url", async () => {
		const adapter = {
			...fakeAdapter,
			beginAuthorization: async () => ({ url: "not a url" }),
		} as unknown as Broken;
		expect(await failedNames(adapter)).toContain(
			"beginAuthorization returns a url and pending",
		);
	});

	it("fails when access_denied throws an untyped error", async () => {
		const adapter = {
			...fakeAdapter,
			completeAuthorization: async () => {
				throw new Error("denied");
			},
		} as unknown as Broken;
		expect(await failedNames(adapter)).toContain(
			"completeAuthorization throws a typed error on access_denied",
		);
	});

	it("passes on the unbroken adapter", async () => {
		expect(await failedNames(fakeAdapter)).toEqual([]);
	});
});
