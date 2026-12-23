import { env } from "cloudflare:workers";
import {
	createChannel,
	createKeyRing,
	upsertCredential,
} from "@app/connections";
import { getDb } from "@app/db";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
import { fakeChannel, profileOf } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { getInsights } from "./get-insights";
import { finishPostSample, insertPostSamples } from "./sample-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const DAY = 86_400_000;
const NOW = new Date("2026-12-20T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

type Watch = {
	views: number | null;
	watchMinutes: number | null;
	averageViewSeconds: number | null;
	averageViewPercent: number | null;
};

/** A direct YouTube channel: the Fake platform is not `youtube`, so the test seeds its own. */
async function youtubeChannel(workspaceId: string, platform = "youtube") {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const handle = `yt${crypto.randomUUID().slice(0, 8)}`;
	const stored = await upsertCredential({
		keyRing,
		workspaceId,
		provider: platform as "youtube",
		credential: {
			externalAccountId: handle,
			secret: { accessToken: "x", refreshToken: "y", handle },
			accessExpiresAt: new Date(Date.now() + 3_600_000),
			refreshExpiresAt: null,
			scopes: [],
		},
	});
	return createChannel(workspaceId, {
		profileId: await profileOf(workspaceId),
		platform: platform as "youtube",
		externalAccountId: handle,
		handle: `@${handle}`,
		displayName: handle,
		publishVia: "api",
		credentialId: stored.id,
		vendorChannelId: `vendor-${handle}`,
	});
}

async function publish(
	workspaceId: string,
	channelId: string,
	days: number,
	watch: Watch | null,
	at: Date = NOW,
) {
	const scheduled = await insertPost({
		workspaceId,
		channelId,
		videoId: null,
		videoName: "clip.mp4",
		caption: "caption",
		options: {},
		scheduledAt: daysAgo(10),
		submissionId: crypto.randomUUID(),
	});
	const claimed = await claimPost({
		workspaceId,
		postId: scheduled.id,
		version: scheduled.version,
	});
	const externalPostId = `ext-${crypto.randomUUID().slice(0, 8)}`;
	const publishedAt = daysAgo(days);
	await markPublished({
		workspaceId,
		postId: scheduled.id,
		version: claimed?.version ?? scheduled.version,
		externalPostId,
		externalUrl: null,
		publishedVia: "api",
		now: publishedAt,
	});
	if (watch === null) return scheduled.id;
	await insertPostSamples({
		workspaceId,
		postId: scheduled.id,
		channelId,
		externalPostId,
		publishedAt,
		samples: [{ sampleKey: "1h", dueAt: publishedAt }],
	});
	await finishPostSample({
		workspaceId,
		postId: scheduled.id,
		sampleKey: "1h",
		attempt: 0,
		result: {
			kind: "done",
			reading: { likes: null, comments: null, shares: null, ...watch },
			now: at,
		},
	});
	return scheduled.id;
}

async function addAudience(
	workspaceId: string,
	channelId: string,
	at: Date,
	audience: { ageGroup: string; gender: string; percent: number }[] | null,
) {
	await getDb().query(
		"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers, audience) VALUES ($1, $2, $3, $4, 10, $5::jsonb)",
		[
			workspaceId,
			channelId,
			at.toISOString().slice(0, 10),
			at,
			audience === null ? null : JSON.stringify(audience),
		],
	);
}

const ask = (workspaceId: string) =>
	getInsights(
		{ workspaceId, profile: "all", rangeDays: 30, tzOffsetMinutes: 0 },
		NOW,
		{ env },
	);

describe("getInsights youtube block", () => {
	it("sums watch minutes and weights the averages by views, leaving out null values and posts with no views", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const channel = await youtubeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 2, {
				views: 100,
				watchMinutes: 60,
				averageViewSeconds: 100,
				averageViewPercent: 50,
			});
			await publish(alice.workspaceId, channel.id, 3, {
				views: 300,
				watchMinutes: 30,
				averageViewSeconds: 200,
				averageViewPercent: 10,
			});
			await publish(alice.workspaceId, channel.id, 4, {
				views: 500,
				watchMinutes: null,
				averageViewSeconds: null,
				averageViewPercent: null,
			});
			await publish(alice.workspaceId, channel.id, 5, {
				views: 0,
				watchMinutes: 5,
				averageViewSeconds: 999,
				averageViewPercent: 99,
			});
			await publish(alice.workspaceId, channel.id, 6, {
				views: null,
				watchMinutes: null,
				averageViewSeconds: 999,
				averageViewPercent: 99,
			});
			await publish(alice.workspaceId, channel.id, 40, {
				views: 100,
				watchMinutes: 1000,
				averageViewSeconds: 1,
				averageViewPercent: 1,
			});
			const { youtube } = await ask(alice.workspaceId);
			expect(youtube).toMatchObject({
				watchMinutes: 95,
				averageViewSeconds: (100 * 100 + 200 * 300) / 400,
				averageViewPercent: (50 * 100 + 10 * 300) / 400,
			});
		});
	});

	it("is absent with no YouTube channel, a Fake channel or no value", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			expect((await ask(alice.workspaceId)).youtube).toBeNull();
			const fake = await fakeChannel(alice.workspaceId);
			await publish(alice.workspaceId, fake.channel.id, 1, {
				views: 10,
				watchMinutes: 5,
				averageViewSeconds: 5,
				averageViewPercent: 5,
			});
			await addAudience(alice.workspaceId, fake.channel.id, daysAgo(1), [
				{ ageGroup: "25-34", gender: "female", percent: 100 },
			]);
			expect((await ask(alice.workspaceId)).youtube).toBeNull();
			const channel = await youtubeChannel(alice.workspaceId);
			await publish(alice.workspaceId, channel.id, 1, {
				views: 10,
				watchMinutes: null,
				averageViewSeconds: null,
				averageViewPercent: null,
			});
			expect((await ask(alice.workspaceId)).youtube).toBeNull();
		});
	});

	it("gives each channel its own latest audience, an empty one as empty, and no figures for a channel with none", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const first = await youtubeChannel(alice.workspaceId);
			const second = await youtubeChannel(alice.workspaceId);
			const third = await youtubeChannel(alice.workspaceId);
			await addAudience(alice.workspaceId, first.id, daysAgo(5), [
				{ ageGroup: "age18-24", gender: "male", percent: 1 },
			]);
			await addAudience(alice.workspaceId, first.id, daysAgo(2), [
				{ ageGroup: "age25-34", gender: "female", percent: 60 },
				{ ageGroup: "age25-34", gender: "male", percent: 40 },
			]);
			await addAudience(alice.workspaceId, first.id, daysAgo(1), null);
			await addAudience(alice.workspaceId, second.id, daysAgo(3), []);
			const { youtube } = await ask(alice.workspaceId);
			expect(youtube?.watchMinutes).toBeNull();
			const byId = Object.fromEntries(
				(youtube?.channels ?? []).map((row) => [row.channelId, row]),
			);
			expect(byId[first.id]).toMatchObject({
				day: "2026-12-18",
				audience: [
					{ ageGroup: "age25-34", gender: "female", percent: 60 },
					{ ageGroup: "age25-34", gender: "male", percent: 40 },
				],
			});
			expect(byId[second.id]).toMatchObject({
				day: "2026-12-17",
				audience: [],
			});
			expect(byId[third.id]).toMatchObject({ day: null, audience: null });
		});
	});

	it("treats a stored audience that does not parse as none, and keeps another workspace out", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const mine = await youtubeChannel(alice.workspaceId);
			const theirs = await youtubeChannel(bob.workspaceId);
			await getDb().query(
				"INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, audience) VALUES ($1, $2, '2026-12-19', $3, '{\"bad\":1}'::jsonb)",
				[alice.workspaceId, mine.id, daysAgo(1)],
			);
			await addAudience(bob.workspaceId, theirs.id, daysAgo(1), [
				{ ageGroup: "25-34", gender: "male", percent: 5 },
			]);
			expect((await ask(alice.workspaceId)).youtube).toBeNull();
		});
	});
});
