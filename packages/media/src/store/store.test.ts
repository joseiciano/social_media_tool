import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { ProfileNotFoundError } from "@app/workspace";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { UnreadableVideoError } from "../probe/errors";
import { buildMp4 } from "../probe/test-builders";
import { beginUpload } from "./begin-upload";
import { cancelUpload } from "./cancel-upload";
import { completeUpload } from "./complete-upload";
import {
	StorageFullError,
	UnsupportedVideoTypeError,
	UploadIncompleteError,
	UploadPartSizeError,
	VideoNotFoundError,
	VideoNotUploadingError,
	VideoTooLargeError,
	WorkspaceDeletingError,
} from "./errors";
import { MAX_VIDEO_BYTES, PART_SIZE_BYTES } from "./limits";
import { uploadPart } from "./upload-part";
import { getVideo, listVideos } from "./video-store";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());
afterEach(() => vi.restoreAllMocks());

const MIB = 1024 * 1024;

/**
 * The 40 MiB test builds the file, pushes three parts through R2, probes it, then reads the object
 * back and hashes both copies. It takes about 1.5 s alone and over 5 s on a loaded machine, so the
 * 5 s default is too short for the data it moves.
 */
const UPLOAD_40_MIB_TIMEOUT_MS = 30_000;

async function profileOf(workspaceId: string): Promise<string> {
	const r = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	return r.rows[0]?.id as string;
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
	return new Blob([bytes as BlobPart]).stream();
}

function sendPart(
	workspaceId: string,
	videoId: string,
	file: Uint8Array,
	partNumber: number,
	partSize = PART_SIZE_BYTES,
) {
	const slice = file.slice((partNumber - 1) * partSize, partNumber * partSize);
	return uploadPart({
		env,
		workspaceId,
		videoId,
		partNumber,
		contentLength: slice.length,
		body: streamOf(slice),
	});
}

async function sha256(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
	return [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

async function rowCount(workspaceId: string): Promise<number> {
	const r = await getDb().query(
		"SELECT count(*)::int AS n FROM video WHERE workspace_id = $1",
		[workspaceId],
	);
	return r.rows[0]?.n as number;
}

describe("upload", () => {
	it(
		"uploads 40 MiB in three parts, out of order and with a repeated part, and completes twice",
		async () => {
			const alice = await users.create("alice");
			await users.inRequest(async () => {
				const file = buildMp4({
					durationSeconds: 12,
					width: 1280,
					height: 720,
					extraBytes: 40 * MIB,
				});
				const profileId = await profileOf(alice.workspaceId);
				const begun = await beginUpload({
					env,
					workspaceId: alice.workspaceId,
					profileId,
					fileName: "C:\\clips\\holiday.MP4",
					sizeBytes: file.length,
				});
				expect(begun.partCount).toBe(3);
				expect(begun.partSizeBytes).toBe(PART_SIZE_BYTES);
				expect(Object.keys(begun).sort()).toEqual([
					"partCount",
					"partSizeBytes",
					"videoId",
				]);
				const etags = new Map<number, string>();
				for (const n of [3, 1, 2, 1]) {
					const { etag } = await sendPart(
						alice.workspaceId,
						begun.videoId,
						file,
						n,
					);
					etags.set(n, etag);
				}
				const parts = [...etags].map(([partNumber, etag]) => ({
					partNumber,
					etag,
				}));
				const ready = await completeUpload({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
					parts,
				});
				expect(ready).toMatchObject({
					id: begun.videoId,
					name: "holiday.MP4",
					status: "ready",
					sizeBytes: file.length,
					container: "mp4",
					durationSeconds: 12,
					width: 1280,
					height: 720,
					videoCodec: "h264",
					profileId,
				});
				const again = await completeUpload({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
					parts,
				});
				expect(again).toEqual(ready);
				const object = await env.MEDIA.get(
					`${alice.workspaceId}/videos/${begun.videoId}`,
				);
				const stored = new Uint8Array((await object?.arrayBuffer()) ?? []);
				expect(stored.length).toBe(file.length);
				expect(await sha256(stored)).toBe(await sha256(file));
				expect(await listVideos(alice.workspaceId)).toHaveLength(1);
				expect(await listVideos(alice.workspaceId, { profileId })).toHaveLength(
					1,
				);
			});
		},
		UPLOAD_40_MIB_TIMEOUT_MS,
	);

	it("refuses bad names, big files and another workspace's profile, leaving no row", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const profileId = await profileOf(alice.workspaceId);
			const base = {
				env,
				workspaceId: alice.workspaceId,
				profileId,
				fileName: "a.mp4",
				sizeBytes: 1000,
			};
			await expect(
				beginUpload({ ...base, fileName: "notes.txt" }),
			).rejects.toBeInstanceOf(UnsupportedVideoTypeError);
			await expect(
				beginUpload({ ...base, fileName: "dir/.mp4/" }),
			).rejects.toBeInstanceOf(UnsupportedVideoTypeError);
			await expect(
				beginUpload({ ...base, sizeBytes: MAX_VIDEO_BYTES + 1 }),
			).rejects.toBeInstanceOf(VideoTooLargeError);
			await expect(
				beginUpload({
					...base,
					profileId: await profileOf(bob.workspaceId),
				}),
			).rejects.toBeInstanceOf(ProfileNotFoundError);
			await expect(
				beginUpload({ ...base, profileId: "all" }),
			).rejects.toBeInstanceOf(ProfileNotFoundError);
			expect(await rowCount(alice.workspaceId)).toBe(0);
		});
	});

	it("refuses an upload past 10 GiB, also when two start together", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const profileId = await profileOf(alice.workspaceId);
			const begin = () =>
				beginUpload({
					env,
					workspaceId: alice.workspaceId,
					profileId,
					fileName: "big.mov",
					sizeBytes: MAX_VIDEO_BYTES,
				});
			for (let i = 0; i < 9; i++) await begin();
			const results = await Promise.allSettled([begin(), begin()]);
			expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
			const failed = results.find((r) => r.status === "rejected");
			expect(failed?.status === "rejected" && failed.reason).toBeInstanceOf(
				StorageFullError,
			);
			expect(await rowCount(alice.workspaceId)).toBe(10);
			await expect(begin()).rejects.toBeInstanceOf(StorageFullError);
		});
	});

	it("refuses a part of the wrong size, a missing part and a part for a ready video", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = buildMp4({ extraBytes: 20 * MIB });
			const begun = await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId: await profileOf(alice.workspaceId),
				fileName: "a.webm",
				sizeBytes: file.length,
			});
			const part = (n: number, length: number | null, bytes: number) =>
				uploadPart({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
					partNumber: n,
					contentLength: length,
					body: streamOf(new Uint8Array(bytes)),
				});
			await expect(part(1, 1000, 1000)).rejects.toBeInstanceOf(
				UploadPartSizeError,
			);
			await expect(part(1, null, PART_SIZE_BYTES)).rejects.toBeInstanceOf(
				UploadPartSizeError,
			);
			await expect(part(3, 100, 100)).rejects.toBeInstanceOf(
				UploadPartSizeError,
			);

			const parts = [];
			for (const n of [1, 2]) {
				parts.push({
					partNumber: n,
					etag: (await sendPart(alice.workspaceId, begun.videoId, file, n))
						.etag,
				});
			}
			await expect(
				completeUpload({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
					parts: parts.slice(0, 1),
				}),
			).rejects.toBeInstanceOf(UploadIncompleteError);
			await completeUpload({
				env,
				workspaceId: alice.workspaceId,
				videoId: begun.videoId,
				parts,
			});
			await expect(
				sendPart(alice.workspaceId, begun.videoId, file, 1),
			).rejects.toBeInstanceOf(VideoNotUploadingError);
			await expect(
				cancelUpload({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
				}),
			).rejects.toBeInstanceOf(VideoNotUploadingError);
		});
	});

	it("hides a video from another workspace", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const begun = await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId: await profileOf(alice.workspaceId),
				fileName: "a.mp4",
				sizeBytes: 1000,
			});
			const asBob = {
				env,
				workspaceId: bob.workspaceId,
				videoId: begun.videoId,
			};
			await expect(
				getVideo(bob.workspaceId, begun.videoId),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			await expect(
				uploadPart({
					...asBob,
					partNumber: 1,
					contentLength: 1000,
					body: streamOf(new Uint8Array(1000)),
				}),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			await expect(
				completeUpload({ ...asBob, parts: [] }),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			await expect(cancelUpload(asBob)).rejects.toBeInstanceOf(
				VideoNotFoundError,
			);
			expect(await rowCount(alice.workspaceId)).toBe(1);
			expect(await listVideos(bob.workspaceId)).toEqual([]);
		});
	});

	it("deletes the object and the row of an unreadable file and returns the reason", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = new Uint8Array(5000).fill(7);
			const begun = await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId: await profileOf(alice.workspaceId),
				fileName: "bad.mp4",
				sizeBytes: file.length,
			});
			const { etag } = await sendPart(
				alice.workspaceId,
				begun.videoId,
				file,
				1,
			);
			const error = await completeUpload({
				env,
				workspaceId: alice.workspaceId,
				videoId: begun.videoId,
				parts: [{ partNumber: 1, etag }],
			}).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(UnreadableVideoError);
			expect((error as UnreadableVideoError).reason).toBe("not_a_video");
			expect(await rowCount(alice.workspaceId)).toBe(0);
			expect(
				await env.MEDIA.head(`${alice.workspaceId}/videos/${begun.videoId}`),
			).toBeNull();
		});
	});

	it("cancels: the multipart upload is aborted and the row is gone", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = buildMp4();
			const begun = await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId: await profileOf(alice.workspaceId),
				fileName: "a.mp4",
				sizeBytes: file.length,
			});
			const { etag } = await sendPart(
				alice.workspaceId,
				begun.videoId,
				file,
				1,
			);
			const upload = await getDb().query(
				"SELECT upload_id FROM video WHERE id = $1",
				[begun.videoId],
			);
			await cancelUpload({
				env,
				workspaceId: alice.workspaceId,
				videoId: begun.videoId,
			});
			expect(await rowCount(alice.workspaceId)).toBe(0);
			await expect(
				env.MEDIA.resumeMultipartUpload(
					`${alice.workspaceId}/videos/${begun.videoId}`,
					upload.rows[0]?.upload_id as string,
				).complete([{ partNumber: 1, etag }]),
			).rejects.toThrow();
			expect(
				await env.MEDIA.head(`${alice.workspaceId}/videos/${begun.videoId}`),
			).toBeNull();
		});
	});

	it("refuses begin, part and complete while the workspace is being deleted, and still cancels", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = buildMp4();
			const profileId = await profileOf(alice.workspaceId);
			const begun = await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId,
				fileName: "a.mp4",
				sizeBytes: file.length,
			});
			const { etag } = await sendPart(
				alice.workspaceId,
				begun.videoId,
				file,
				1,
			);
			await getDb().query(
				"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
				[alice.workspaceId],
			);
			await expect(
				beginUpload({
					env,
					workspaceId: alice.workspaceId,
					profileId,
					fileName: "b.mp4",
					sizeBytes: 10,
				}),
			).rejects.toBeInstanceOf(WorkspaceDeletingError);
			await expect(
				sendPart(alice.workspaceId, begun.videoId, file, 1),
			).rejects.toBeInstanceOf(WorkspaceDeletingError);
			await expect(
				completeUpload({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
					parts: [{ partNumber: 1, etag }],
				}),
			).rejects.toBeInstanceOf(WorkspaceDeletingError);
			await cancelUpload({
				env,
				workspaceId: alice.workspaceId,
				videoId: begun.videoId,
			});
			expect(await rowCount(alice.workspaceId)).toBe(0);
		});
	});

	it("logs started, ready and rejected with ids only", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
			const profileId = await profileOf(alice.workspaceId);
			const run = async (file: Uint8Array, name: string) => {
				const begun = await beginUpload({
					env,
					workspaceId: alice.workspaceId,
					profileId,
					fileName: name,
					sizeBytes: file.length,
					requestId: "req-1",
				});
				const { etag } = await sendPart(
					alice.workspaceId,
					begun.videoId,
					file,
					1,
				);
				await completeUpload({
					env,
					workspaceId: alice.workspaceId,
					videoId: begun.videoId,
					parts: [{ partNumber: 1, etag }],
					requestId: "req-1",
				}).catch(() => undefined);
				return begun.videoId;
			};
			const good = await run(buildMp4(), "a.mp4");
			const bad = await run(new Uint8Array(100), "b.mp4");
			const lines = log.mock.calls.map((call) =>
				JSON.parse(String(call[0])),
			) as Record<string, unknown>[];
			const find = (msg: string, videoId: string) =>
				lines.find((l) => l.msg === msg && l.videoId === videoId);
			expect(find("video_upload_started", good)).toEqual({
				level: "info",
				msg: "video_upload_started",
				workspaceId: alice.workspaceId,
				videoId: good,
				requestId: "req-1",
			});
			expect(find("video_ready", good)).toMatchObject({
				workspaceId: alice.workspaceId,
				requestId: "req-1",
			});
			expect(find("video_rejected", bad)).toMatchObject({
				workspaceId: alice.workspaceId,
				reason: "not_a_video",
			});
			const upload = await getDb().query(
				"SELECT r2_key FROM video WHERE id = $1",
				[good],
			);
			const text = JSON.stringify(lines);
			expect(text).not.toContain(upload.rows[0]?.r2_key);
			expect(text).not.toContain("uploadId");
			expect(text).not.toContain("videos/");
		});
	});
});
