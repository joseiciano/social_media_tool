import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import {
	beginUpload,
	clearVideoUsage,
	completeUpload,
	registerVideoUsage,
	uploadPart,
} from "@app/media";
import { buildMp4 } from "@app/media/testing";
import { createTestUsers } from "@app/testing";
import { createProfile } from "@app/workspace";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { buildMediaPage } from "./media-page";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

const on = { ...env, DEV_ROUTES: "1" };

afterAll(() => users.cleanup());
afterEach(clearVideoUsage);

async function addVideo(
	workspaceId: string,
	profileId: string,
	fileName: string,
	options: { finish: boolean; durationSeconds?: number },
) {
	const bytes = buildMp4({
		width: 640,
		height: 360,
		durationSeconds: options.durationSeconds ?? 7,
	});
	const begun = await beginUpload({
		env,
		workspaceId,
		profileId,
		fileName,
		sizeBytes: bytes.length,
	});
	if (!options.finish) return begun.videoId;
	const { etag } = await uploadPart({
		env,
		workspaceId,
		videoId: begun.videoId,
		partNumber: 1,
		contentLength: bytes.length,
		body: new Blob([bytes as BlobPart]).stream(),
	});
	await completeUpload({
		env,
		workspaceId,
		videoId: begun.videoId,
		parts: [{ partNumber: 1, etag }],
	});
	return begun.videoId;
}

describe("buildMediaPage", () => {
	it("lists ready videos newest first, by profile or all, and never another workspace's", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const first = await getDb().query<{ id: string }>(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			const firstId = first.rows[0]?.id as string;
			const cooking = await createProfile(alice.workspaceId, {
				name: "Cooking",
			});
			const bobProfile = await getDb().query<{ id: string }>(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[bob.workspaceId],
			);
			const older = await addVideo(alice.workspaceId, firstId, "old.mp4", {
				finish: true,
			});
			const newer = await addVideo(alice.workspaceId, cooking.id, "new.mp4", {
				finish: true,
			});
			await addVideo(alice.workspaceId, firstId, "half.mp4", {
				finish: false,
			});
			await addVideo(
				bob.workspaceId,
				bobProfile.rows[0]?.id as string,
				"bob.mp4",
				{ finish: true },
			);

			const all = await buildMediaPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			});
			expect(all.profiles.map((profile) => profile.name)).toContain("Cooking");
			expect(all.videos.map((video) => video.id)).toEqual([newer, older]);
			expect(all.videos[0]).toMatchObject({
				name: "new.mp4",
				profileId: cooking.id,
				width: 640,
				height: 360,
				durationSeconds: 7,
			});
			expect(all.videos[0]?.checks).toEqual([
				{ platform: "linkedin", name: "LinkedIn", ok: true, problems: [] },
				{ platform: "x", name: "X", ok: true, problems: [] },
				{ platform: "tiktok", name: "TikTok", ok: true, problems: [] },
				{ platform: "bluesky", name: "Bluesky", ok: true, problems: [] },
				{ platform: "youtube", name: "YouTube", ok: true, problems: [] },
				{ platform: "fake", name: "Fake", ok: true, problems: [] },
			]);

			const one = await buildMediaPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: cooking.id,
			});
			expect(one.videos.map((video) => video.id)).toEqual([newer]);

			const foreign = await buildMediaPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: bobProfile.rows[0]?.id as string,
			});
			expect(foreign.videos.map((video) => video.id)).toEqual([newer, older]);

			const theirs = await buildMediaPage({
				env: on,
				workspaceId: bob.workspaceId,
				profile: "all",
			});
			expect(theirs.videos.map((video) => video.name)).toEqual(["bob.mp4"]);
		});
	});

	it("has only the LinkedIn, X, TikTok, Bluesky and YouTube chips when Fake is off, and a too-long video fails the Fake rules", async () => {
		const { alice } = await users.pair();
		await users.inRequest(async () => {
			const first = await getDb().query<{ id: string }>(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			await addVideo(alice.workspaceId, first.rows[0]?.id as string, "a.mp4", {
				finish: true,
			});
			const off = await buildMediaPage({
				env: { ...env, DEV_ROUTES: "0" },
				workspaceId: alice.workspaceId,
				profile: undefined,
			});
			expect(off.videos[0]?.checks.map((check) => check.platform)).toEqual([
				"linkedin",
				"x",
				"tiktok",
				"bluesky",
				"youtube",
			]);
			await addVideo(alice.workspaceId, first.rows[0]?.id as string, "b.mp4", {
				finish: true,
				durationSeconds: 700,
			});
			const long = await buildMediaPage({
				env: on,
				workspaceId: alice.workspaceId,
				profile: undefined,
			});
			expect(long.videos[0]?.checks).toEqual([
				{ platform: "linkedin", name: "LinkedIn", ok: true, problems: [] },
				{ platform: "x", name: "X", ok: true, problems: [] },
				{
					platform: "tiktok",
					name: "TikTok",
					ok: false,
					problems: [
						{ code: "too_long", message: "Too long for TikTok (max 10:00)" },
					],
				},
				{
					platform: "bluesky",
					name: "Bluesky",
					ok: false,
					problems: [
						{ code: "too_long", message: "Too long for Bluesky (max 3:00)" },
					],
				},
				{ platform: "youtube", name: "YouTube", ok: true, problems: [] },
				{
					platform: "fake",
					name: "Fake",
					ok: false,
					problems: [
						{ code: "too_long", message: "Too long for Fake (max 10:00)" },
					],
				},
			]);
		});
	});
	it("carries a link's label and end time for its own video only, and cleans up first", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const profile = async (workspaceId: string) =>
				(
					await getDb().query<{ id: string }>(
						"SELECT id FROM profile WHERE workspace_id = $1",
						[workspaceId],
					)
				).rows[0]?.id as string;
			const mine = await addVideo(
				alice.workspaceId,
				await profile(alice.workspaceId),
				"mine.mp4",
				{ finish: true },
			);
			const plain = await addVideo(
				alice.workspaceId,
				await profile(alice.workspaceId),
				"plain.mp4",
				{ finish: true },
			);
			const theirs = await addVideo(
				bob.workspaceId,
				await profile(bob.workspaceId),
				"theirs.mp4",
				{ finish: true },
			);
			const stale = await addVideo(
				alice.workspaceId,
				await profile(alice.workspaceId),
				"stale.mp4",
				{ finish: false },
			);
			await getDb().query(
				"UPDATE video SET created_at = now() - interval '30 hours' WHERE id = $1",
				[stale],
			);
			await getDb().query(
				`INSERT INTO video_public_link (workspace_id, video_id, owner_key, label, expires_at)
				VALUES ($1, $2, 'a', 'Friday post', now() + interval '2 hours'),
					($3, $4, 'b', 'Bob post', now() + interval '2 hours'),
					($1, $5, 'c', 'Old post', now() - interval '1 hour')`,
				[alice.workspaceId, mine, bob.workspaceId, theirs, plain],
			);

			const page = await buildMediaPage({
				env,
				workspaceId: alice.workspaceId,
				profile: undefined,
			});
			const byId = new Map(page.videos.map((video) => [video.id, video]));
			expect(byId.get(mine)?.link?.label).toBe("Friday post");
			const end = byId.get(mine)?.link?.expiresAt ?? "";
			expect(new Date(end).getTime()).toBeGreaterThan(Date.now());
			expect(byId.get(plain)?.link).toBeNull();
			expect(byId.has(theirs)).toBe(false);
			const left = await getDb().query(
				"SELECT count(*)::int AS n FROM video_public_link WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			expect(left.rows[0]?.n).toBe(1);
			const gone = await getDb().query("SELECT 1 FROM video WHERE id = $1", [
				stale,
			]);
			expect(gone.rows).toHaveLength(0);

			const bobPage = await buildMediaPage({
				env,
				workspaceId: bob.workspaceId,
				profile: undefined,
			});
			expect(bobPage.videos[0]?.link?.label).toBe("Bob post");
		});
	});

	it("shows usedBy only while a usage source is registered", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const profile = await getDb().query<{ id: string }>(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			const used = await addVideo(
				alice.workspaceId,
				profile.rows[0]?.id as string,
				"used.mp4",
				{ finish: true },
			);
			const free = await addVideo(
				alice.workspaceId,
				profile.rows[0]?.id as string,
				"free.mp4",
				{ finish: true },
			);
			const page = () =>
				buildMediaPage({
					env,
					workspaceId: alice.workspaceId,
					profile: undefined,
				});
			expect((await page()).videos.map((v) => v.usedBy)).toEqual([null, null]);
			registerVideoUsage({
				name: "scheduler",
				countActivePosts: async () => new Map([[used, 2]]),
			});
			const byId = new Map((await page()).videos.map((v) => [v.id, v]));
			expect(byId.get(used)?.usedBy).toBe(2);
			expect(byId.get(free)?.usedBy).toBe(0);
		});
	});
});
