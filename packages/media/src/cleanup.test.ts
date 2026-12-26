import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { cleanupWorkspaceMedia } from "./cleanup";
import { beginUpload } from "./store/begin-upload";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());
afterEach(() => vi.restoreAllMocks());

async function profileOf(workspaceId: string): Promise<string> {
	const r = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	return r.rows[0]?.id as string;
}

async function startUpload(workspaceId: string, name = "a.mp4") {
	const begun = await beginUpload({
		env,
		workspaceId,
		profileId: await profileOf(workspaceId),
		fileName: name,
		sizeBytes: 1000,
	});
	return begun.videoId;
}

async function age(videoId: string, hours: number) {
	await getDb().query(
		"UPDATE video SET created_at = now() - make_interval(hours => $2) WHERE id = $1",
		[videoId, hours],
	);
}

async function makeReady(videoId: string) {
	await getDb().query(
		`UPDATE video SET status = 'ready', container = 'mp4', duration_seconds = 5, width = 640, height = 360,
		video_codec = 'h264', audio_codec = 'aac', frame_rate = 30, ready_at = now(), upload_id = NULL WHERE id = $1`,
		[videoId],
	);
}

async function addLink(
	workspaceId: string,
	videoId: string,
	owner: string,
	hoursFromNow: number,
) {
	const r = await getDb().query(
		`INSERT INTO video_public_link (workspace_id, video_id, owner_key, label, expires_at)
		VALUES ($1, $2, $3, 'post', now() + make_interval(hours => $4)) RETURNING id`,
		[workspaceId, videoId, owner, hoursFromNow],
	);
	return r.rows[0]?.id as string;
}

async function videoIds(workspaceId: string): Promise<string[]> {
	const r = await getDb().query(
		"SELECT id FROM video WHERE workspace_id = $1 ORDER BY id",
		[workspaceId],
	);
	return r.rows.map((row) => row.id as string).sort();
}

async function linkCount(workspaceId: string): Promise<number> {
	const r = await getDb().query(
		"SELECT count(*)::int AS n FROM video_public_link WHERE workspace_id = $1",
		[workspaceId],
	);
	return r.rows[0]?.n as number;
}

describe("cleanupWorkspaceMedia", () => {
	it("deletes an expired link and keeps a live one", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const video = await startUpload(alice.workspaceId);
			await makeReady(video);
			const expired = await addLink(alice.workspaceId, video, "old", -1);
			const live = await addLink(alice.workspaceId, video, "new", 1);
			const log = vi.spyOn(console, "log");
			await cleanupWorkspaceMedia({ env, workspaceId: alice.workspaceId });
			const left = await getDb().query(
				"SELECT id FROM video_public_link WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			expect(left.rows.map((row) => row.id)).toEqual([live]);
			const lines = log.mock.calls.map((call) => String(call[0]));
			const line = lines.find((l) => l.includes("video_link_expired")) ?? "";
			expect(JSON.parse(line)).toEqual({
				level: "info",
				msg: "video_link_expired",
				workspaceId: alice.workspaceId,
				videoId: video,
				linkId: expired,
			});
		});
	});

	it("aborts and deletes a 25-hour-old upload, keeps a 1-hour-old one and every ready video", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const old = await startUpload(alice.workspaceId, "old.mp4");
			const fresh = await startUpload(alice.workspaceId, "fresh.mp4");
			const readyOld = await startUpload(alice.workspaceId, "ready.mp4");
			await makeReady(readyOld);
			await age(old, 25);
			await age(fresh, 1);
			await age(readyOld, 100);
			const uploadId = (
				await getDb().query("SELECT upload_id FROM video WHERE id = $1", [old])
			).rows[0]?.upload_id as string;
			const key = `${alice.workspaceId}/videos/${old}`;
			const log = vi.spyOn(console, "log");
			await cleanupWorkspaceMedia({ env, workspaceId: alice.workspaceId });
			expect(await videoIds(alice.workspaceId)).toEqual(
				[fresh, readyOld].sort(),
			);
			await expect(
				env.MEDIA.resumeMultipartUpload(key, uploadId).uploadPart(
					1,
					new Uint8Array(1),
				),
			).rejects.toThrow();
			const lines = log.mock.calls.map((call) => String(call[0]));
			const line = lines.find((l) => l.includes("video_cleanup")) ?? "";
			expect(JSON.parse(line)).toEqual({
				level: "info",
				msg: "video_cleanup",
				workspaceId: alice.workspaceId,
				videoId: old,
				reason: "abandoned_upload",
			});
			expect(lines.join("\n")).not.toContain(uploadId);
			expect(lines.join("\n")).not.toContain(key);
		});
	});

	it("changes nothing on a second run", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const old = await startUpload(alice.workspaceId);
			const video = await startUpload(alice.workspaceId, "b.mp4");
			await makeReady(video);
			await addLink(alice.workspaceId, video, "old", -1);
			await age(old, 30);
			await cleanupWorkspaceMedia({ env, workspaceId: alice.workspaceId });
			const after = await videoIds(alice.workspaceId);
			const log = vi.spyOn(console, "log");
			await cleanupWorkspaceMedia({ env, workspaceId: alice.workspaceId });
			expect(await videoIds(alice.workspaceId)).toEqual(after);
			expect(await linkCount(alice.workspaceId)).toBe(0);
			expect(log).not.toHaveBeenCalled();
		});
	});

	it("goes on with the next upload when one fails, and logs the failure", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const bad = await startUpload(alice.workspaceId, "bad.mp4");
			const good = await startUpload(alice.workspaceId, "good.mp4");
			await age(bad, 30);
			await age(good, 30);
			const flaky = {
				MEDIA: {
					resumeMultipartUpload(key: string, uploadId: string) {
						if (key.endsWith(bad)) throw new TypeError("storage down");
						return env.MEDIA.resumeMultipartUpload(key, uploadId);
					},
				} as unknown as R2Bucket,
			};
			const log = vi.spyOn(console, "log");
			await cleanupWorkspaceMedia({
				env: flaky,
				workspaceId: alice.workspaceId,
			});
			expect(await videoIds(alice.workspaceId)).not.toContain(good);
			const lines = log.mock.calls.map((call) => String(call[0]));
			const line = lines.find((l) => l.includes("video_cleanup_failed")) ?? "";
			expect(JSON.parse(line)).toEqual({
				level: "info",
				msg: "video_cleanup_failed",
				workspaceId: alice.workspaceId,
				videoId: bad,
				reason: "TypeError",
			});
		});
	});

	it("touches only the given workspace", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const aliceOld = await startUpload(alice.workspaceId);
			const bobOld = await startUpload(bob.workspaceId);
			const bobVideo = await startUpload(bob.workspaceId, "b.mp4");
			await makeReady(bobVideo);
			await addLink(bob.workspaceId, bobVideo, "old", -1);
			await age(aliceOld, 30);
			await age(bobOld, 30);
			await cleanupWorkspaceMedia({ env, workspaceId: alice.workspaceId });
			expect(await videoIds(alice.workspaceId)).toEqual([]);
			expect(await videoIds(bob.workspaceId)).toContain(bobOld);
			expect(await linkCount(bob.workspaceId)).toBe(1);
		});
	});

	it("runs when an upload begins", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const old = await startUpload(alice.workspaceId);
			const video = await startUpload(alice.workspaceId, "b.mp4");
			await makeReady(video);
			await addLink(alice.workspaceId, video, "old", -1);
			await age(old, 30);
			const fresh = await startUpload(alice.workspaceId, "c.mp4");
			expect(await videoIds(alice.workspaceId)).toEqual([video, fresh].sort());
			expect(await linkCount(alice.workspaceId)).toBe(0);
		});
	});
});
