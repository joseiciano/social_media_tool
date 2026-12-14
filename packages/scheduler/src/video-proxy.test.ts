import { env } from "cloudflare:workers";
import { PermanentError } from "@app/connections";
import { getDb } from "@app/db";
import { collect } from "@app/media/testing/source";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { FILE, readyVideo } from "../testing/support";
import { createVideoProxy, linkLabelFor } from "./video-proxy";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const db = { connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY };

async function proxyFor(workspaceId: string, videoId: string, owner: string) {
	return createVideoProxy({
		env,
		db,
		workspaceId,
		videoId,
		linkOwner: owner,
		linkLabel: "Fake",
	});
}

describe("video proxy", () => {
	it("gives the real metadata, the requested range and one public URL", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const videoId = await readyVideo(alice.workspaceId);
			const owner = crypto.randomUUID();
			const proxy = await proxyFor(alice.workspaceId, videoId, owner);
			expect(proxy).toMatchObject({
				sizeBytes: FILE.length,
				contentType: "video/mp4",
				durationSeconds: 4,
				width: 640,
				height: 360,
			});
			const range = await collect(await proxy.read({ offset: 10, length: 20 }));
			expect(Array.from(range)).toEqual(Array.from(FILE.slice(10, 30)));
			const whole = await collect(await proxy.read());
			expect(whole.length).toBe(FILE.length);
			const first = await proxy.publicUrl();
			expect(await proxy.publicUrl()).toBe(first);
			const links = await getDb().query(
				"SELECT label FROM video_public_link WHERE workspace_id = $1 AND owner_key = $2",
				[alice.workspaceId, owner],
			);
			expect(links.rows).toEqual([{ label: "Fake" }]);
		});
	});

	it("throws PermanentError from read and publicUrl when the video is deleted", async () => {
		const alice = await users.create("alice");
		await users.inRequest(async () => {
			const videoId = await readyVideo(alice.workspaceId);
			const proxy = await proxyFor(alice.workspaceId, videoId, "owner-gone");
			await getDb().query("DELETE FROM video WHERE id = $1", [videoId]);
			const read = proxy.read();
			await expect(read).rejects.toBeInstanceOf(PermanentError);
			await expect(read).rejects.toMatchObject({
				userMessage: "The video is no longer in the library.",
			});
			await expect(proxy.publicUrl()).rejects.toBeInstanceOf(PermanentError);
		});
	});

	it("refuses a video of another workspace", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const videoId = await readyVideo(alice.workspaceId);
			await expect(
				proxyFor(bob.workspaceId, videoId, "owner-x"),
			).rejects.toBeInstanceOf(PermanentError);
		});
	});
});

describe("linkLabelFor", () => {
	it("adds 'through Buffer' for a Buffer channel only", () => {
		expect(linkLabelFor("TikTok", "api")).toBe("TikTok");
		expect(linkLabelFor("TikTok", "buffer")).toBe("TikTok through Buffer");
	});
});
