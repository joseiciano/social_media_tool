import { env } from "cloudflare:workers";
import { UnauthenticatedError } from "@app/auth";
import { getDb } from "@app/db";
import { beginUpload, completeUpload, uploadPart } from "@app/media";
import { buildMp4 } from "@app/media/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import {
	handleDevMediaKeys,
	handleDevMediaLinkCreate,
	handleDevMediaLinkRelease,
} from "./dev-media";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());

const on = {
	...env,
	DEV_ROUTES: "1",
	BETTER_AUTH_URL: "http://localhost:5199",
};
const off = { ...on, DEV_ROUTES: undefined } as unknown as typeof on;
const zero = { ...on, DEV_ROUTES: "0" };
const FILE = buildMp4({ extraBytes: 5000 });

const signedIn = (workspaceId: string) => async () => ({ workspaceId });
const signedOut = async () => {
	throw new UnauthenticatedError();
};

const linkRequest = (body: unknown) =>
	new Request("http://localhost:5199/__dev/media/link", {
		method: "POST",
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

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

describe("dev media routes", () => {
	it.each([
		["unset", off],
		["0", zero],
	])("answer 404 with DEV_ROUTES %s", async (_label, e) => {
		const requireSession = signedIn("w");
		expect((await handleDevMediaKeys({ env: e, requireSession })).status).toBe(
			404,
		);
		expect(
			(
				await handleDevMediaLinkCreate({
					env: e,
					request: linkRequest({ videoId: crypto.randomUUID(), label: "x" }),
					requireSession,
				})
			).status,
		).toBe(404);
		expect(
			(await handleDevMediaLinkRelease({ env: e, requireSession })).status,
		).toBe(404);
	});

	it("answer 401 without a session", async () => {
		expect(
			(await handleDevMediaKeys({ env: on, requireSession: signedOut })).status,
		).toBe(401);
		expect(
			(
				await handleDevMediaLinkCreate({
					env: on,
					request: linkRequest({ videoId: crypto.randomUUID(), label: "x" }),
					requireSession: signedOut,
				})
			).status,
		).toBe(401);
		expect(
			(await handleDevMediaLinkRelease({ env: on, requireSession: signedOut }))
				.status,
		).toBe(401);
	});

	it.each([
		["not json", "nope"],
		["no label", { videoId: crypto.randomUUID() }],
		["a bad video id", { videoId: "x", label: "a" }],
		[
			"a workspace id",
			{ videoId: crypto.randomUUID(), label: "a", workspaceId: "w" },
		],
	])("refuse a link request with %s", async (_label, body) => {
		const response = await handleDevMediaLinkCreate({
			env: on,
			request: linkRequest(body),
			requireSession: signedIn("w"),
		});
		expect(response.status).toBe(400);
	});

	it("lists only the session workspace's keys, makes a link, and releases it", async () => {
		const { alice, bob } = await users.pair();
		await users.inRequest(async () => {
			const id = await readyVideo(alice.workspaceId);
			await readyVideo(bob.workspaceId);

			const keys = await handleDevMediaKeys({
				env: on,
				requireSession: signedIn(alice.workspaceId),
			});
			expect(await keys.json()).toEqual({
				keys: [`${alice.workspaceId}/videos/${id}`],
			});

			const created = await handleDevMediaLinkCreate({
				env: on,
				request: linkRequest({ videoId: id, label: "Verify" }),
				requireSession: signedIn(alice.workspaceId),
			});
			expect(created.status).toBe(200);
			const { url } = (await created.json()) as { url: string };
			expect(url).toMatch(/^http:\/\/localhost:5199\/files\/public\//);

			const foreign = await handleDevMediaLinkCreate({
				env: on,
				request: linkRequest({ videoId: id, label: "Verify" }),
				requireSession: signedIn(bob.workspaceId),
			});
			expect(foreign.status).toBe(404);

			const released = await handleDevMediaLinkRelease({
				env: on,
				requireSession: signedIn(alice.workspaceId),
			});
			expect(await released.json()).toEqual({ released: 1 });
			const again = await handleDevMediaLinkRelease({
				env: on,
				requireSession: signedIn(alice.workspaceId),
			});
			expect(await again.json()).toEqual({ released: 0 });
		});
	});
});
