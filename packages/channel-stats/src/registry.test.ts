import { afterEach, describe, expect, it } from "vitest";
import {
	clearChannelStats,
	getChannelStats,
	hasQueuedPostsSource,
	registerChannelStats,
} from "./registry";

afterEach(clearChannelStats);

describe("channel stats registry", () => {
	it("gives '0 queued' and 'Not synced yet' for a channel when nothing is registered", async () => {
		const stats = await getChannelStats("w1", ["c1"]);
		expect(stats.get("c1")).toEqual({
			queuedPosts: 0,
			lastSync: "Not synced yet",
		});
		expect(hasQueuedPostsSource()).toBe(false);
	});

	it("gives the registered values, and the defaults for a channel the source leaves out", async () => {
		const calls: Array<[string, string[]]> = [];
		registerChannelStats({
			name: "scheduler",
			queuedPosts: async (workspaceId, ids) => {
				calls.push([workspaceId, ids]);
				return new Map([["c1", 4]]);
			},
			lastSync: async () => new Map([["c2", "Synced 2 hours ago"]]),
		});
		const stats = await getChannelStats("w1", ["c1", "c2"]);
		expect(calls).toEqual([["w1", ["c1", "c2"]]]);
		expect(stats.get("c1")).toEqual({
			queuedPosts: 4,
			lastSync: "Not synced yet",
		});
		expect(stats.get("c2")).toEqual({
			queuedPosts: 0,
			lastSync: "Synced 2 hours ago",
		});
		expect(hasQueuedPostsSource()).toBe(true);
	});

	it("keeps the defaults when a source throws, and a later source still applies", async () => {
		registerChannelStats({
			name: "broken",
			queuedPosts: async () => {
				throw new Error("db down");
			},
		});
		registerChannelStats({
			name: "insights",
			lastSync: async () => new Map([["c1", "Synced now"]]),
		});
		const stats = await getChannelStats("w1", ["c1"]);
		expect(stats.get("c1")).toEqual({ queuedPosts: 0, lastSync: "Synced now" });
	});

	it("registering the same name again replaces the source and an empty id list calls no source", async () => {
		let called = 0;
		registerChannelStats({
			name: "scheduler",
			queuedPosts: async () => new Map([["c1", 1]]),
		});
		registerChannelStats({
			name: "scheduler",
			queuedPosts: async () => {
				called += 1;
				return new Map([["c1", 9]]);
			},
		});
		expect((await getChannelStats("w1", ["c1"])).get("c1")?.queuedPosts).toBe(
			9,
		);
		called = 0;
		expect((await getChannelStats("w1", [])).size).toBe(0);
		expect(called).toBe(0);
	});
});
