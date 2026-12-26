import { env } from "cloudflare:workers";
import { schedulePosts } from "@app/scheduler";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import {
	fakeChannel,
	profileOf,
	readyVideo,
} from "../../scheduler/testing/support";
import { getChannelStats, hasQueuedPostsSource } from "./index";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

describe("the scheduler's queued posts source", () => {
	it("is registered by the package index and counts scheduled posts per channel", async () => {
		const user = await users.create("cs");
		await users.inRequest(async () => {
			const a = (await fakeChannel(user.workspaceId)).channel.id;
			const b = (await fakeChannel(user.workspaceId)).channel.id;
			await schedulePosts(
				{
					workspaceId: user.workspaceId,
					submissionId: crypto.randomUUID(),
					profileId: await profileOf(user.workspaceId),
					videoId: await readyVideo(user.workspaceId),
					caption: "c",
					scheduledAt: new Date(Date.now() + 600_000),
					targets: [{ channelId: a, options: { visibility: "public" } }],
				},
				{ env },
			);
			expect(hasQueuedPostsSource()).toBe(true);
			const stats = await getChannelStats(user.workspaceId, [a, b]);
			expect(stats.get(a)?.queuedPosts).toBe(1);
			expect(stats.get(b)?.queuedPosts).toBe(0);
		});
	});
});
