import { env } from "cloudflare:workers";
import { createTestUsers } from "@app/testing";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
	DuplicateAccountCleanupError,
	listAccountCleanups,
	registerAccountCleanup,
	summarizeAccountDeletion,
} from "./account-cleanup-registry";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
const unregister: (() => void)[] = [];

afterEach(() => {
	for (const remove of unregister.splice(0)) remove();
});
afterAll(() => users.cleanup());

const add = (...args: Parameters<typeof registerAccountCleanup>) => {
	unregister.push(registerAccountCleanup(...args));
};
const noop = async () => {};
const none = async () => [];

describe("registerAccountCleanup types", () => {
	it("accepts name and summarize, or name, summarize, phase and cleanup", () => {
		add({ name: "reg-types-summary", summarize: none });
		add({
			name: "reg-types-full",
			summarize: none,
			phase: "vendor",
			cleanup: noop,
		});
	});

	it("rejects an entry with only one of phase and cleanup, or an unknown phase", () => {
		// @ts-expect-error phase without cleanup
		const onlyPhase: Parameters<typeof add>[0] = {
			name: "reg-only-phase",
			summarize: none,
			phase: "stop",
		};
		// @ts-expect-error cleanup without phase
		const onlyCleanup: Parameters<typeof add>[0] = {
			name: "reg-only-cleanup",
			summarize: none,
			cleanup: noop,
		};
		const badPhase: Parameters<typeof add>[0] = {
			name: "reg-bad-phase",
			summarize: none,
			// @ts-expect-error an unknown phase
			phase: "later",
			cleanup: noop,
		};
		expect([onlyPhase, onlyCleanup, badPhase]).toHaveLength(3);
	});
});

describe("account cleanup registry", () => {
	it("lists cleanups in phase order: stop, vendor, revoke, storage", () => {
		add({
			name: "reg-storage",
			summarize: none,
			phase: "storage",
			cleanup: noop,
		});
		add({
			name: "reg-revoke",
			summarize: none,
			phase: "revoke",
			cleanup: noop,
		});
		add({ name: "reg-stop", summarize: none, phase: "stop", cleanup: noop });
		add({
			name: "reg-vendor",
			summarize: none,
			phase: "vendor",
			cleanup: noop,
		});
		add({ name: "reg-summary-only", summarize: none });
		const names = listAccountCleanups()
			.map((entry) => entry.name)
			.filter((name) => name.startsWith("reg-"));
		expect(names).toEqual([
			"reg-stop",
			"reg-vendor",
			"reg-revoke",
			"reg-storage",
		]);
	});

	it("rejects a second entry with the same name", () => {
		add({ name: "reg-dup", summarize: none });
		expect(() =>
			registerAccountCleanup({ name: "reg-dup", summarize: none }),
		).toThrow(DuplicateAccountCleanupError);
	});

	it("removes an entry with the function register returns", () => {
		const remove = registerAccountCleanup({
			name: "reg-removed",
			summarize: none,
			phase: "stop",
			cleanup: noop,
		});
		remove();
		expect(listAccountCleanups().map((entry) => entry.name)).not.toContain(
			"reg-removed",
		);
	});

	it("collects every summary line and skips modules that return none", async () => {
		add({
			name: "reg-lines",
			summarize: async (workspaceId) => [`one for ${workspaceId}`, "two"],
		});
		add({ name: "reg-empty", summarize: none });
		const alice = await users.create("alice");
		const lines = await users.inRequest(() =>
			summarizeAccountDeletion(alice.workspaceId),
		);
		expect(lines).toContain(`one for ${alice.workspaceId}`);
		expect(lines).toContain("two");
		expect(lines.filter((line) => line === "")).toEqual([]);
	});
});
