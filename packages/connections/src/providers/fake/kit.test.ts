import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	type AdapterKitOptions,
	adapterKitCases,
	runAdapterKit,
	type VendorScenario,
} from "../../../testing";
import type { ProviderAdapter } from "../../contract/adapter";
import { PermanentError } from "../../errors";
import { fakeAdapter } from "./adapter";
import type { FakeFaultResult } from "./faults";
import {
	fakeChannel,
	fakeCred,
	fakeCtx,
	fakePublishInput,
	setFault,
} from "./test-support";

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

/** The Fake vendor is in-process, so a failure is scripted through its fault switch. */
const options: AdapterKitOptions<typeof fakeAdapter.secretSchema> = {
	vendor: async (scenario) => {
		if (scenario.kind !== "ok") {
			const call = FAULT_OF[scenario.operation];
			if (call) await setFault(call, resultOf(scenario));
		}
		return fakeCtx();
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

	it("passes on the unbroken adapter", async () => {
		expect(await failedNames(fakeAdapter)).toEqual([]);
	});
});
