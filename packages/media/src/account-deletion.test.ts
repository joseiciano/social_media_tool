import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { cleanupMedia, summarizeMedia } from "./account-deletion";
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

async function readyVideo(workspaceId: string): Promise<string> {
	const begun = await beginUpload({
		env,
		workspaceId,
		profileId: await profileOf(workspaceId),
		fileName: "a.mp4",
		sizeBytes: 1000,
	});
	await getDb().query(
		`UPDATE video SET status = 'ready', container = 'mp4', duration_seconds = 5, width = 640, height = 360,
		video_codec = 'h264', audio_codec = 'aac', frame_rate = 30, ready_at = now(), upload_id = NULL WHERE id = $1`,
		[begun.videoId],
	);
	await env.MEDIA.put(`${workspaceId}/videos/${begun.videoId}`, "x");
	return begun.videoId;
}

const keysUnder = async (prefix: string) =>
	(await env.MEDIA.list({ prefix })).objects.map((o) => o.key);

describe("summarizeMedia", () => {
	it("says 1 video, N videos, and nothing for none; unfinished uploads do not count", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			expect(await summarizeMedia(alice.workspaceId)).toEqual([]);
			await readyVideo(alice.workspaceId);
			await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId: await profileOf(alice.workspaceId),
				fileName: "u.mp4",
				sizeBytes: 1000,
			});
			expect(await summarizeMedia(alice.workspaceId)).toEqual([
				"1 video is deleted from storage.",
			]);
			await readyVideo(alice.workspaceId);
			expect(await summarizeMedia(alice.workspaceId)).toEqual([
				"2 videos are deleted from storage.",
			]);
		}));
});

describe("cleanupMedia", () => {
	it("removes videos, unfinished uploads and objects with no row, keeps other workspaces, and is safe twice", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const bob = await users.create("bob");
			const w = alice.workspaceId;
			await readyVideo(w);
			await readyVideo(w);
			const upload = await beginUpload({
				env,
				workspaceId: w,
				profileId: await profileOf(w),
				fileName: "u.mp4",
				sizeBytes: 1000,
			});
			await env.MEDIA.put(`${w}/videos/${crypto.randomUUID()}`, "orphan");
			const bobId = await readyVideo(bob.workspaceId);
			const uploadKey = `${w}/videos/${upload.videoId}`;
			const row = await getDb().query(
				"SELECT upload_id FROM video WHERE id = $1",
				[upload.videoId],
			);
			const uploadId = String(row.rows[0]?.upload_id);
			await env.MEDIA.resumeMultipartUpload(uploadKey, uploadId).uploadPart(
				1,
				"x",
			);
			const log = vi.spyOn(console, "log").mockImplementation(() => {});

			await cleanupMedia(w);
			expect(await keysUnder(`${w}/`)).toEqual([]);
			await expect(
				env.MEDIA.resumeMultipartUpload(uploadKey, uploadId).uploadPart(1, "x"),
			).rejects.toThrow();
			expect(await keysUnder(`${bob.workspaceId}/`)).toEqual([
				`${bob.workspaceId}/videos/${bobId}`,
			]);

			await cleanupMedia(w);
			expect(await keysUnder(`${w}/`)).toEqual([]);
			const lines = log.mock.calls.map((c) => String(c[0]));
			expect(lines.some((l) => l.includes('"video_storage_deleted"'))).toBe(
				true,
			);
			expect(lines.join("\n")).not.toContain("/videos/");
		}));

	it(
		"removes more than 1,000 objects",
		() =>
			users.inRequest(async () => {
				const alice = await users.create("alice");
				const w = alice.workspaceId;
				for (let start = 0; start < 1001; start += 250) {
					await Promise.all(
						Array.from({ length: Math.min(250, 1001 - start) }, (_, i) =>
							env.MEDIA.put(`${w}/videos/bulk-${start + i}`, ""),
						),
					);
				}
				expect(
					(await env.MEDIA.list({ prefix: `${w}/`, limit: 1000 })).truncated,
				).toBe(true);
				await cleanupMedia(w);
				expect(await keysUnder(`${w}/`)).toEqual([]);
			}),
		60_000,
	);
});
