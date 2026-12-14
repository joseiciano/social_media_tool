import { env } from "cloudflare:workers";
import {
	createChannel,
	createKeyRing,
	upsertCredential,
} from "@app/connections";
import { getDb } from "@app/db";
import { beginUpload, completeUpload, uploadPart, videoKey } from "@app/media";
import { buildMp4 } from "@app/media/testing";
import { z } from "zod";

export const FILE = buildMp4({
	durationSeconds: 4,
	width: 640,
	height: 360,
	extraBytes: 5000,
});

export async function profileOf(workspaceId: string): Promise<string> {
	const result = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	return z.uuid().parse(result.rows[0]?.id);
}

/** Needs a DB scope. Uploads FILE through media-library and returns the ready video's id. */
export async function readyVideo(
	workspaceId: string,
	fileName = "clip.mp4",
): Promise<string> {
	const begun = await beginUpload({
		env,
		workspaceId,
		profileId: await profileOf(workspaceId),
		fileName,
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

export const r2KeyOf = videoKey;

/** Needs a DB scope. A Fake credential and channel of the workspace's profile. */
export async function fakeChannel(
	workspaceId: string,
	options: { publishVia?: "api" | "buffer" } = {},
) {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const handle = `h${crypto.randomUUID().slice(0, 8)}`;
	const stored = await upsertCredential({
		keyRing,
		workspaceId,
		provider: options.publishVia === "buffer" ? "buffer" : "fake",
		credential: {
			externalAccountId: handle,
			secret: {
				accessToken: "fake-at-secret-token",
				refreshToken: `fake-rt-${crypto.randomUUID()}`,
				handle,
				accountCount: 1,
			},
			accessExpiresAt: new Date(Date.now() + 3_600_000),
			refreshExpiresAt: null,
			scopes: ["fake.read", "fake.publish"],
		},
	});
	const channel = await createChannel(workspaceId, {
		profileId: await profileOf(workspaceId),
		platform: "fake",
		externalAccountId: handle,
		handle: `@${handle}`,
		displayName: handle,
		publishVia: options.publishVia ?? "api",
		credentialId: stored.id,
		vendorChannelId: `fake-channel-${handle}`,
	});
	return { channel, credentialId: stored.id };
}
