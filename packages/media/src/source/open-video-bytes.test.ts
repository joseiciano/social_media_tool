import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import {
	checkVideoSourceRanges,
	collect,
	createFakeVideoSource,
} from "../../testing/source";
import { buildMp4 } from "../probe/test-builders";
import { beginUpload } from "../store/begin-upload";
import { completeUpload } from "../store/complete-upload";
import { VideoNotFoundError } from "../store/errors";
import { uploadPart } from "../store/upload-part";
import { videoKey } from "../store/video-store";
import { VideoGoneError, VideoRangeError } from "./errors";
import { openVideoBytes } from "./open-video-bytes";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());

const MIB = 1024 * 1024;

async function profileOf(workspaceId: string): Promise<string> {
	const r = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	return r.rows[0]?.id as string;
}

async function begin(workspaceId: string, file: Uint8Array) {
	return beginUpload({
		env,
		workspaceId,
		profileId: await profileOf(workspaceId),
		fileName: "clip.mp4",
		sizeBytes: file.length,
	});
}

async function uploadReady(workspaceId: string, file: Uint8Array) {
	const begun = await begin(workspaceId, file);
	const parts: { partNumber: number; etag: string }[] = [];
	for (let n = 1; n <= begun.partCount; n++) {
		const slice = file.slice(
			(n - 1) * begun.partSizeBytes,
			n * begun.partSizeBytes,
		);
		const { etag } = await uploadPart({
			env,
			workspaceId,
			videoId: begun.videoId,
			partNumber: n,
			contentLength: slice.length,
			body: new Blob([slice as BlobPart]).stream(),
		});
		parts.push({ partNumber: n, etag });
	}
	await completeUpload({ env, workspaceId, videoId: begun.videoId, parts });
	return begun.videoId;
}

describe("openVideoBytes", () => {
	it("reads any range of a 40 MiB video, like the fake", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = buildMp4({
				durationSeconds: 12,
				width: 1280,
				height: 720,
				extraBytes: 40 * MIB,
			});
			const videoId = await uploadReady(alice.workspaceId, file);
			const source = await openVideoBytes({
				env,
				workspaceId: alice.workspaceId,
				videoId,
			});
			expect(source).toMatchObject({
				contentType: "video/mp4",
				durationSeconds: 12,
				width: 1280,
				height: 720,
			});
			await checkVideoSourceRanges(source, file);

			const fake = createFakeVideoSource({
				bytes: file,
				contentType: "video/mp4",
				durationSeconds: 12,
				width: 1280,
				height: 720,
			});
			await checkVideoSourceRanges(fake, file);
			expect(await fake.publicUrl()).toMatch(/^https:\/\//);
		});
	}, 120_000);

	it("streams: cancelling after the first chunk stops the read", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = buildMp4({
				durationSeconds: 5,
				width: 640,
				height: 360,
				extraBytes: 30 * MIB,
			});
			const videoId = await uploadReady(alice.workspaceId, file);
			const source = await openVideoBytes({
				env,
				workspaceId: alice.workspaceId,
				videoId,
			});
			const stream = await source.read({ offset: 0, length: 30 * MIB });
			const reader = stream.getReader();
			const first = await reader.read();
			expect(first.done).toBe(false);
			expect(first.value?.length ?? 0).toBeLessThan(30 * MIB);
			await reader.cancel();
			expect((await reader.read()).done).toBe(true);
			const whole = await collect(await source.read());
			expect(whole.length).toBe(file.length);
		});
	}, 120_000);

	it("throws VideoGoneError when the object was deleted behind the row", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = buildMp4({ durationSeconds: 3, width: 320, height: 240 });
			const videoId = await uploadReady(alice.workspaceId, file);
			const source = await openVideoBytes({
				env,
				workspaceId: alice.workspaceId,
				videoId,
			});
			await env.MEDIA.delete(videoKey(alice.workspaceId, videoId));
			const error = await source.read().catch((e: unknown) => e);
			expect(error).toBeInstanceOf(VideoGoneError);
			expect(error).toMatchObject({
				name: "VideoGoneError",
				userMessage: "The video is no longer in the library.",
			});
			await expect(
				source.read({ offset: 0, length: 1 }),
			).rejects.toBeInstanceOf(VideoGoneError);
			await expect(
				source.read({ offset: 99999999, length: 1 }),
			).rejects.toBeInstanceOf(VideoRangeError);
		});
	});

	it("throws VideoNotFoundError for another workspace and for an uploading video", async () => {
		const alice = await users.create("alice");
		const bob = await users.create("bob");
		await users.inRequest(async () => {
			const file = buildMp4({ durationSeconds: 3, width: 320, height: 240 });
			const videoId = await uploadReady(alice.workspaceId, file);
			await expect(
				openVideoBytes({ env, workspaceId: bob.workspaceId, videoId }),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			const uploading = await begin(alice.workspaceId, file);
			await expect(
				openVideoBytes({
					env,
					workspaceId: alice.workspaceId,
					videoId: uploading.videoId,
				}),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			await expect(
				openVideoBytes({
					env,
					workspaceId: alice.workspaceId,
					videoId: "not-a-uuid",
				}),
			).rejects.toBeInstanceOf(VideoNotFoundError);
		});
	});
});
