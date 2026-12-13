import { env } from "cloudflare:workers";
import { UnauthenticatedError } from "@app/auth";
import { getDb } from "@app/db";
import { beginUpload, completeUpload, uploadPart } from "@app/media";
import { buildMp4 } from "@app/media/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { handleVideoFile } from "./media-file-handler";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());

const FILE = buildMp4({ extraBytes: 5000 });

async function readyVideo(workspaceId: string): Promise<string> {
	const profile = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	const begun = await beginUpload({
		env,
		workspaceId,
		profileId: profile.rows[0]?.id as string,
		fileName: "clip.mp4",
		sizeBytes: FILE.length,
	});
	const { etag } = await uploadPart({
		env,
		workspaceId,
		videoId: begun.videoId,
		partNumber: 1,
		contentLength: FILE.length,
		body: new Blob([FILE as BlobPart]).stream(),
	});
	await completeUpload({
		env,
		workspaceId,
		videoId: begun.videoId,
		parts: [{ partNumber: 1, etag }],
	});
	return begun.videoId;
}

function get(
	workspaceId: string | null,
	videoId: string,
	range?: string,
	method = "GET",
) {
	return handleVideoFile({
		env,
		request: new Request(`http://localhost:5173/files/videos/${videoId}`, {
			method,
			headers: range ? { range } : {},
		}),
		videoId,
		requireSession: async () => {
			if (workspaceId === null) throw new UnauthenticatedError();
			return { userId: "u", workspaceId };
		},
	});
}

describe("GET /files/videos/<id>", () => {
	it("serves the owner's bytes in full and by range, and refuses everyone else", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const id = await readyVideo(alice.workspaceId);
			const size = FILE.length;

			const full = await get(alice.workspaceId, id);
			expect(full.status).toBe(200);
			expect(full.headers.get("content-type")).toBe("video/mp4");
			expect(full.headers.get("cache-control")).toBe("private, no-store");
			expect(full.headers.get("accept-ranges")).toBe("bytes");
			expect(full.headers.get("x-content-type-options")).toBe("nosniff");
			expect(full.headers.get("content-length")).toBe(String(size));
			expect(new Uint8Array(await full.arrayBuffer())).toEqual(FILE);

			const first = await get(alice.workspaceId, id, "bytes=0-99");
			expect(first.status).toBe(206);
			expect(first.headers.get("content-range")).toBe(`bytes 0-99/${size}`);
			expect(first.headers.get("content-length")).toBe("100");
			expect(new Uint8Array(await first.arrayBuffer())).toEqual(
				FILE.slice(0, 100),
			);

			const middle = await get(alice.workspaceId, id, "bytes=200-299");
			expect(middle.status).toBe(206);
			expect(middle.headers.get("content-range")).toBe(`bytes 200-299/${size}`);
			expect(new Uint8Array(await middle.arrayBuffer())).toEqual(
				FILE.slice(200, 300),
			);

			const suffix = await get(alice.workspaceId, id, "bytes=-50");
			expect(suffix.status).toBe(206);
			expect(suffix.headers.get("content-range")).toBe(
				`bytes ${size - 50}-${size - 1}/${size}`,
			);
			expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(
				FILE.slice(size - 50),
			);

			const open = await get(alice.workspaceId, id, `bytes=${size - 10}-`);
			expect(open.status).toBe(206);
			expect(open.headers.get("content-length")).toBe("10");
			await open.arrayBuffer();

			const past = await get(alice.workspaceId, id, `bytes=${size}-`);
			expect(past.status).toBe(416);
			expect(past.headers.get("content-range")).toBe(`bytes */${size}`);

			const head = await get(alice.workspaceId, id, undefined, "HEAD");
			expect(head.status).toBe(200);
			expect(head.headers.get("content-length")).toBe(String(size));
			expect((await head.arrayBuffer()).byteLength).toBe(0);

			expect((await get(null, id)).status).toBe(401);
			expect((await get(bob.workspaceId, id)).status).toBe(404);
			expect((await get(alice.workspaceId, crypto.randomUUID())).status).toBe(
				404,
			);
			expect((await get(alice.workspaceId, "not-a-uuid")).status).toBe(404);
		});
	});

	it("answers 404 for a video that is still uploading", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const profile = await getDb().query(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[alice.workspaceId],
			);
			const begun = await beginUpload({
				env,
				workspaceId: alice.workspaceId,
				profileId: profile.rows[0]?.id as string,
				fileName: "clip.mp4",
				sizeBytes: FILE.length,
			});
			expect((await get(alice.workspaceId, begun.videoId)).status).toBe(404);
		});
	});
});
