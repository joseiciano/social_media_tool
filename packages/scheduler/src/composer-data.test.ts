import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { beginUpload } from "@app/media";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { FILE, fakeChannel, profileOf, readyVideo } from "../testing/support";
import { checkComposer, getComposerData } from "./composer-data";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

async function setup(name: string) {
	const user = await users.create(name);
	return users.inRequest(async () => {
		const profileId = await profileOf(user.workspaceId);
		const channel = await fakeChannel(user.workspaceId);
		const videoId = await readyVideo(user.workspaceId);
		const other = await getDb().query<{ id: string }>(
			"INSERT INTO profile (workspace_id, name, color) VALUES ($1, 'Cooking', 'violet') RETURNING id",
			[user.workspaceId],
		);
		const otherProfileId = String(other.rows[0]?.id);
		const second = await fakeChannel(user.workspaceId);
		await getDb().query(
			"UPDATE channel SET profile_id = $1 WHERE id = $2 AND workspace_id = $3",
			[otherProfileId, second.channel.id, user.workspaceId],
		);
		return {
			workspaceId: user.workspaceId,
			profileId,
			otherProfileId,
			channel: channel.channel,
			credentialId: channel.credentialId,
			otherChannel: second.channel,
			videoId,
		};
	});
}

describe("getComposerData", () => {
	it("returns the ready videos and the accounts of the profile only", async () => {
		const ctx = await setup("alice");
		await users.inRequest(async () => {
			await beginUpload({
				env,
				workspaceId: ctx.workspaceId,
				profileId: ctx.profileId,
				fileName: "half.mp4",
				sizeBytes: FILE.length,
			});
			const data = await getComposerData({
				env,
				workspaceId: ctx.workspaceId,
				profileId: ctx.profileId,
			});
			expect(data?.videos.map((v) => v.id)).toEqual([ctx.videoId]);
			expect(data?.accounts).toEqual([
				{
					id: ctx.channel.id,
					platform: "fake",
					handle: ctx.channel.handle,
					publishVia: "api",
					status: "active",
					captionMaxLength: 500,
				},
			]);
			const cooking = await getComposerData({
				env,
				workspaceId: ctx.workspaceId,
				profileId: ctx.otherProfileId,
			});
			expect(cooking?.videos).toEqual([]);
			expect(cooking?.accounts.map((a) => a.id)).toEqual([ctx.otherChannel.id]);
		});
	});

	it("returns null for a profile of another workspace", async () => {
		const alice = await setup("alice2");
		const bob = await setup("bob2");
		await users.inRequest(async () => {
			expect(
				await getComposerData({
					env,
					workspaceId: bob.workspaceId,
					profileId: alice.profileId,
				}),
			).toBeNull();
		});
	});
});

describe("checkComposer", () => {
	const input = (ctx: Awaited<ReturnType<typeof setup>>) => ({
		workspaceId: ctx.workspaceId,
		profileId: ctx.profileId,
		videoId: ctx.videoId,
		channelIds: [ctx.channel.id],
		caption: "hello",
	});

	it("says Fits with the count and the limit", async () => {
		const ctx = await setup("alice3");
		await users.inRequest(async () => {
			expect(await checkComposer(input(ctx), { env })).toEqual([
				{ channelId: ctx.channel.id, ok: true, text: "Fits Fake · 5/500" },
			]);
		});
	});

	it("says Pick a video without one, one line each", async () => {
		const ctx = await setup("alice4");
		await users.inRequest(async () => {
			const lines = await checkComposer(
				{ ...input(ctx), videoId: null },
				{ env },
			);
			expect(lines).toEqual([
				{ channelId: ctx.channel.id, ok: false, text: "Pick a video" },
			]);
		});
	});

	it("gives the caption problem and the reconnect sentence", async () => {
		const ctx = await setup("alice5");
		await users.inRequest(async () => {
			const long = await checkComposer(
				{ ...input(ctx), caption: "x".repeat(501) },
				{ env },
			);
			expect(long[0]).toMatchObject({
				ok: false,
				text: "Caption too long for Fake (max 500).",
			});
			await getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed' WHERE id = $1",
				[ctx.credentialId],
			);
			const expired = await checkComposer(input(ctx), { env });
			expect(expired[0]).toEqual({
				channelId: ctx.channel.id,
				ok: false,
				text: `Reconnect Fake (${ctx.channel.handle}) first.`,
			});
		});
	});

	it("refuses an account of another profile and one of another workspace", async () => {
		const alice = await setup("alice6");
		const bob = await setup("bob6");
		await users.inRequest(async () => {
			const lines = await checkComposer(
				{
					...input(alice),
					channelIds: [alice.otherChannel.id, bob.channel.id],
				},
				{ env },
			);
			expect(lines.map((l) => [l.ok, l.text])).toEqual([
				[false, "This account belongs to another profile."],
				[false, "This account is not connected."],
			]);
		});
	});

	it("returns no lines for a bad input", async () => {
		expect(
			await checkComposer(
				{
					workspaceId: "x",
					profileId: "y",
					videoId: null,
					channelIds: [],
					caption: "",
				},
				{ env },
			),
		).toEqual([]);
	});
});
