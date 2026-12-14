import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clearVideoUsage,
	countVideoUsage,
	hasVideoUsageSource,
	registerVideoUsage,
} from "./usage";

afterEach(() => {
	clearVideoUsage();
	vi.restoreAllMocks();
});

describe("video usage registry", () => {
	it("counts 0 for every video and reports no source when nothing is registered", async () => {
		expect(hasVideoUsageSource()).toBe(false);
		const counts = await countVideoUsage("w1", ["a", "b"]);
		expect([...counts]).toEqual([
			["a", 0],
			["b", 0],
		]);
	});

	it("gives the registered counts, passes the workspace id, and counts 0 for a video the source leaves out", async () => {
		const calls: Array<[string, string[]]> = [];
		registerVideoUsage({
			name: "scheduler",
			countActivePosts: async (workspaceId, ids) => {
				calls.push([workspaceId, ids]);
				return new Map([["a", 2]]);
			},
		});
		expect(hasVideoUsageSource()).toBe(true);
		const counts = await countVideoUsage("w1", ["a", "b"]);
		expect(counts.get("a")).toBe(2);
		expect(counts.get("b")).toBe(0);
		expect(calls).toEqual([["w1", ["a", "b"]]]);
	});

	it("replaces a source registered twice under one name and adds up different names", async () => {
		registerVideoUsage({
			name: "scheduler",
			countActivePosts: async () => new Map([["a", 5]]),
		});
		registerVideoUsage({
			name: "scheduler",
			countActivePosts: async () => new Map([["a", 1]]),
		});
		registerVideoUsage({
			name: "other",
			countActivePosts: async () => new Map([["a", 2]]),
		});
		expect((await countVideoUsage("w1", ["a"])).get("a")).toBe(3);
	});

	it("skips a source that throws, logs it by name, and keeps the others", async () => {
		const log = vi.spyOn(console, "log");
		registerVideoUsage({
			name: "broken",
			countActivePosts: async () => {
				throw new Error("db down");
			},
		});
		registerVideoUsage({
			name: "good",
			countActivePosts: async () => new Map([["a", 1]]),
		});
		const counts = await countVideoUsage("w1", ["a"], "req-1");
		expect(counts.get("a")).toBe(1);
		const line = log.mock.calls
			.map((call) => String(call[0]))
			.find((l) => l.includes("video_usage_source_failed"));
		expect(JSON.parse(line ?? "{}")).toEqual({
			level: "info",
			msg: "video_usage_source_failed",
			workspaceId: "w1",
			requestId: "req-1",
			source: "broken",
			reason: "Error",
		});
	});
});
