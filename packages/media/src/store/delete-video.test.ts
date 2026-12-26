import { env } from "cloudflare:workers";
import { getDb, withTransaction } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { clearVideoUsage, registerVideoUsage } from "../usage";
import { beginUpload } from "./begin-upload";
import { deleteVideo } from "./delete-video";
import {
	VideoInUseError,
	VideoNotFoundError,
	VideoStillUploadingError,
} from "./errors";
import { videoKey } from "./video-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());
afterEach(() => {
	clearVideoUsage();
	vi.restoreAllMocks();
});

async function profileOf(workspaceId: string): Promise<string> {
	const r = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	return r.rows[0]?.id as string;
}

async function readyVideo(workspaceId: string, withObject = true) {
	const begun = await beginUpload({
		env,
		workspaceId,
		profileId: await profileOf(workspaceId),
		fileName: "clip.mp4",
		sizeBytes: 1000,
	});
	await getDb().query(
		`UPDATE video SET status = 'ready', container = 'mp4', duration_seconds = 5, width = 640, height = 360,
		video_codec = 'h264', audio_codec = 'aac', frame_rate = 30, ready_at = now(), upload_id = NULL WHERE id = $1`,
		[begun.videoId],
	);
	const key = videoKey(workspaceId, begun.videoId);
	if (withObject) await env.MEDIA.put(key, new Uint8Array(1000));
	return { videoId: begun.videoId, key };
}

async function rowExists(videoId: string): Promise<boolean> {
	const r = await getDb().query("SELECT 1 FROM video WHERE id = $1", [videoId]);
	return r.rows.length === 1;
}

describe("deleteVideo", () => {
	it("removes the object, the row and its links", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { videoId, key } = await readyVideo(alice.workspaceId);
			await getDb().query(
				`INSERT INTO video_public_link (workspace_id, video_id, owner_key, label, expires_at)
				VALUES ($1, $2, 'o', 'post', now() + interval '1 hour')`,
				[alice.workspaceId, videoId],
			);
			const log = vi.spyOn(console, "log");
			await deleteVideo({ env, workspaceId: alice.workspaceId, videoId });
			expect(await env.MEDIA.head(key)).toBeNull();
			expect(await rowExists(videoId)).toBe(false);
			const links = await getDb().query(
				"SELECT 1 FROM video_public_link WHERE video_id = $1",
				[videoId],
			);
			expect(links.rows).toHaveLength(0);
			const line = log.mock.calls
				.map((call) => String(call[0]))
				.find((l) => l.includes("video_deleted"));
			expect(JSON.parse(line ?? "{}")).toEqual({
				level: "info",
				msg: "video_deleted",
				workspaceId: alice.workspaceId,
				videoId,
			});
		});
	});

	it("completes when the object is already missing, so a retry finishes the job", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { videoId } = await readyVideo(alice.workspaceId, false);
			await deleteVideo({ env, workspaceId: alice.workspaceId, videoId });
			expect(await rowExists(videoId)).toBe(false);
		});
	});

	it("keeps the row when the object delete fails, and a retry deletes it", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { videoId, key } = await readyVideo(alice.workspaceId);
			const failing = {
				MEDIA: {
					delete: async () => {
						throw new Error("r2 down");
					},
				},
			} as unknown as typeof env;
			await expect(
				deleteVideo({
					env: failing,
					workspaceId: alice.workspaceId,
					videoId,
				}),
			).rejects.toThrow("r2 down");
			expect(await rowExists(videoId)).toBe(true);
			expect(await env.MEDIA.head(key)).not.toBeNull();
			await deleteVideo({ env, workspaceId: alice.workspaceId, videoId });
			expect(await rowExists(videoId)).toBe(false);
		});
	});

	it("refuses a video that is still uploading", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const begun = await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId: await profileOf(alice.workspaceId),
				fileName: "a.mp4",
				sizeBytes: 1000,
			});
			await expect(
				deleteVideo({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
				}),
			).rejects.toBeInstanceOf(VideoStillUploadingError);
			expect(await rowExists(begun.videoId)).toBe(true);
		});
	});

	it("returns not found for another user's video and for a bad id, and deletes nothing", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const { videoId, key } = await readyVideo(alice.workspaceId);
			await expect(
				deleteVideo({ env, workspaceId: bob.workspaceId, videoId }),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			await expect(
				deleteVideo({
					env,
					workspaceId: alice.workspaceId,
					videoId: "not-a-uuid",
				}),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			expect(await rowExists(videoId)).toBe(true);
			expect(await env.MEDIA.head(key)).not.toBeNull();
		});
	});

	it("refuses a used video with the sentence and the count, and deletes nothing", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { videoId, key } = await readyVideo(alice.workspaceId);
			registerVideoUsage({
				name: "scheduler",
				countActivePosts: async () => new Map([[videoId, 2]]),
			});
			const error = await deleteVideo({
				env,
				workspaceId: alice.workspaceId,
				videoId,
			}).then(
				() => null,
				(reason: unknown) => reason,
			);
			expect(error).toBeInstanceOf(VideoInUseError);
			expect((error as VideoInUseError).postCount).toBe(2);
			expect((error as VideoInUseError).message).toBe(
				"Scheduled posts use this video. Remove them first.",
			);
			expect(await rowExists(videoId)).toBe(true);
			expect(await env.MEDIA.head(key)).not.toBeNull();
		});
	});

	it("deletes when a source throws, and logs the skipped source", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { videoId } = await readyVideo(alice.workspaceId);
			registerVideoUsage({
				name: "broken",
				countActivePosts: async () => {
					throw new Error("down");
				},
			});
			const log = vi.spyOn(console, "log");
			await deleteVideo({ env, workspaceId: alice.workspaceId, videoId });
			expect(await rowExists(videoId)).toBe(false);
			expect(
				log.mock.calls.some((call) =>
					String(call[0]).includes("video_usage_source_failed"),
				),
			).toBe(true);
		});
	});

	it("checks usage only after it holds the row lock, so a source that changes its answer cannot delete a used video", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const { videoId, key } = await readyVideo(alice.workspaceId);
			let used = 0;
			registerVideoUsage({
				name: "scheduler",
				countActivePosts: async () => new Map([[videoId, used]]),
			});
			let release: () => void = () => undefined;
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			let locked: () => void = () => undefined;
			const lockTaken = new Promise<void>((resolve) => {
				locked = resolve;
			});
			const holder = withTransaction(async (tx) => {
				await tx.query("SELECT id FROM video WHERE id = $1 FOR UPDATE", [
					videoId,
				]);
				locked();
				await held;
			});
			await lockTaken;
			const deleting = deleteVideo({
				env,
				workspaceId: alice.workspaceId,
				videoId,
			}).then(
				() => null,
				(reason: unknown) => reason,
			);
			await new Promise((resolve) => setTimeout(resolve, 300));
			used = 1;
			release();
			await holder;
			expect(await deleting).toBeInstanceOf(VideoInUseError);
			expect(await rowExists(videoId)).toBe(true);
			expect(await env.MEDIA.head(key)).not.toBeNull();
		});
	});
});
