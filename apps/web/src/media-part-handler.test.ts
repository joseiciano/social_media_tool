import { env } from "cloudflare:workers";
import { UnauthenticatedError } from "@app/auth";
import { getDb } from "@app/db";
import {
	beginUpload,
	completeUpload,
	StorageFullError,
	UnreadableVideoError,
	WorkspaceDeletingError,
} from "@app/media";
import { buildMp4 } from "@app/media/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { mediaErrorResponse } from "./media-errors";
import { handleUploadPart } from "./media-part-handler";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());

const ORIGIN = "http://localhost:5173";

async function start(workspaceId: string, bytes: Uint8Array) {
	const profile = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	return beginUpload({
		env,
		workspaceId,
		profileId: profile.rows[0]?.id as string,
		fileName: "clip.mp4",
		sizeBytes: bytes.length,
	});
}

function put(
	workspaceId: string | null,
	videoId: string,
	body: Uint8Array,
	headers: Record<string, string | undefined> = { origin: ORIGIN },
	partNumber = "1",
) {
	return handleUploadPart({
		env,
		request: new Request(
			`${ORIGIN}/files/uploads/${videoId}/parts/${partNumber}`,
			{
				method: "PUT",
				body: body as BodyInit,
				headers: {
					"content-length": String(body.length),
					...(Object.fromEntries(
						Object.entries(headers).filter(([, v]) => v !== undefined),
					) as Record<string, string>),
				},
			},
		),
		videoId,
		partNumber,
		requireSession: async () => {
			if (workspaceId === null) throw new UnauthenticatedError();
			return { userId: "u", workspaceId };
		},
	});
}

async function code(response: Response): Promise<string> {
	const json = (await response.json()) as { error: { code: string } };
	return json.error.code;
}

describe("PUT upload part", () => {
	it("stores a part and returns its etag, and refuses each bad request", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const file = buildMp4();
			const begun = await start(alice.workspaceId, file);

			const noSession = await put(null, begun.videoId, file);
			expect(noSession.status).toBe(401);

			for (const headers of [
				{},
				{ origin: "https://evil.example" },
				{ origin: "null" },
			]) {
				const response = await put(
					alice.workspaceId,
					begun.videoId,
					file,
					headers,
				);
				expect(response.status).toBe(403);
			}

			const wrongSize = await put(
				alice.workspaceId,
				begun.videoId,
				file.slice(0, file.length - 1),
			);
			expect(wrongSize.status).toBe(400);
			expect(await code(wrongSize)).toBe("UPLOAD_PART_SIZE");
			expect(
				(await put(alice.workspaceId, begun.videoId, file, undefined, "2"))
					.status,
			).toBe(400);
			expect(
				(await put(alice.workspaceId, begun.videoId, file, undefined, "x"))
					.status,
			).toBe(400);

			const other = await put(bob.workspaceId, begun.videoId, file);
			expect(other.status).toBe(404);

			const ok = await put(alice.workspaceId, begun.videoId, file);
			expect(ok.status).toBe(200);
			const { etag } = (await ok.json()) as { etag: string };
			expect(etag).toBeTruthy();

			await completeUpload({
				env,
				workspaceId: alice.workspaceId,
				videoId: begun.videoId,
				parts: [{ partNumber: 1, etag }],
			});
			const afterReady = await put(alice.workspaceId, begun.videoId, file);
			expect(afterReady.status).toBe(409);
			expect(await code(afterReady)).toBe("VIDEO_NOT_UPLOADING");
		});
	});

	it("answers 409 while the workspace is being deleted", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const file = buildMp4();
			const begun = await start(alice.workspaceId, file);
			await getDb().query(
				"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
				[alice.workspaceId],
			);
			const response = await put(alice.workspaceId, begun.videoId, file);
			expect(response.status).toBe(409);
			expect(await code(response)).toBe("WORKSPACE_DELETING");
		});
	});
});

describe("media error mapping", () => {
	it("maps the upload errors to status codes and sentences", async () => {
		const deleting = mediaErrorResponse(new WorkspaceDeletingError());
		expect(deleting?.status).toBe(409);
		const full = mediaErrorResponse(new StorageFullError());
		expect(full?.status).toBe(409);
		expect(await full?.json()).toEqual({
			error: {
				code: "STORAGE_FULL",
				message: "Your storage is full. Delete a video to make room.",
			},
		});
		const unreadable = mediaErrorResponse(
			new UnreadableVideoError("fragmented"),
		);
		expect(unreadable?.status).toBe(422);
		expect(await unreadable?.json()).toMatchObject({
			error: {
				message: "This is a fragmented MP4. Export it again as a normal MP4.",
			},
		});
		expect(mediaErrorResponse(new Error("x"))).toBeNull();
	});
});
