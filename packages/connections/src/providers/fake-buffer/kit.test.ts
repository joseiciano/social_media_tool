import {
	type AdapterKitOptions,
	runAdapterKit,
	type VendorScenario,
} from "../../../testing";
import { type FakeFaultResult, setFakeFaults } from "../fake/faults";
import {
	devEnv,
	fakeChannel,
	fakeCred,
	fakeCtx,
	fakePublishInput,
} from "../fake/test-support";
import { fakeBufferAdapter } from "./adapter";

const FAULT_OF: Record<string, "refresh" | "publish"> = {
	refresh: "refresh",
	publish: "publish",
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
const options: AdapterKitOptions<typeof fakeBufferAdapter.secretSchema> = {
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
	cred: {
		...fakeCred(),
		secret: {
			accessToken: "fake-at-1",
			refreshToken: `fake-rt-${crypto.randomUUID()}`,
			handle: "ada",
			accountCount: 2,
			organizationId: "ada-org-1",
		},
	},
	channel: { ...fakeChannel, publishVia: "buffer", provider: "buffer" },
	publishInput: fakePublishInput(),
	skipErrorMapping: ["listAccounts"],
};

runAdapterKit(fakeBufferAdapter, options);
