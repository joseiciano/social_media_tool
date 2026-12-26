import { env } from "cloudflare:workers";
import { UnauthenticatedError } from "@app/auth";
import { insertPostSamples } from "@app/insights";
import { claimPost, insertPost, markPublished } from "@app/scheduler";
import { fakeChannel } from "@app/scheduler/testing";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { handleDevInsightsRead } from "./dev-insights";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const on = { DEV_ROUTES: "1" } as Pick<Env, "DEV_ROUTES">;
const off = { DEV_ROUTES: undefined } as unknown as Pick<Env, "DEV_ROUTES">;
const zero = { DEV_ROUTES: "0" } as Pick<Env, "DEV_ROUTES">;

const signedIn = (workspaceId: string) => async () => ({ workspaceId });
const signedOut = async () => {
	throw new UnauthenticatedError();
};
const post = (body: unknown) =>
	new Request("http://localhost:5199/__dev/insights/read", {
		method: "POST",
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

async function pendingReading(workspaceId: string) {
	const { channel } = await fakeChannel(workspaceId);
	const publishedAt = new Date(Date.now() - 3_600_000);
	const scheduled = await insertPost({
		workspaceId,
		channelId: channel.id,
		videoId: null,
		videoName: "clip.mp4",
		caption: "a private caption",
		options: {},
		scheduledAt: new Date(Date.now() - 1000),
		submissionId: crypto.randomUUID(),
	});
	const claimed = await claimPost({
		workspaceId,
		postId: scheduled.id,
		version: scheduled.version,
	});
	const published = await markPublished({
		workspaceId,
		postId: scheduled.id,
		version: claimed?.version ?? scheduled.version,
		externalPostId: "fake-post-dev",
		externalUrl: null,
		publishedVia: "api",
		now: publishedAt,
	});
	await insertPostSamples({
		workspaceId,
		postId: published.id,
		channelId: channel.id,
		externalPostId: "fake-post-dev",
		publishedAt,
		samples: [{ sampleKey: "1h", dueAt: new Date(Date.now() + 3_600_000) }],
	});
	return published.id;
}

describe("dev insights read route", () => {
	it.each([
		["unset", off],
		["0", zero],
	])("answers 404 with DEV_ROUTES %s", async (_label, e) => {
		const response = await handleDevInsightsRead({
			env: e,
			request: post({ channelId: crypto.randomUUID() }),
			requireSession: signedIn("w"),
		});
		expect(response.status).toBe(404);
	});

	it("answers 401 without a session", async () => {
		const response = await handleDevInsightsRead({
			env: on,
			request: post({ channelId: crypto.randomUUID() }),
			requireSession: signedOut,
		});
		expect(response.status).toBe(401);
	});

	it.each([
		["not json", "nope"],
		["a workspace id", { channelId: crypto.randomUUID(), workspaceId: "w" }],
		["a bad key", { postId: crypto.randomUUID(), sampleKey: "2h" }],
	])("refuses a body with %s", async (_label, body) => {
		const response = await handleDevInsightsRead({
			env: on,
			request: post(body),
			requireSession: signedIn("w"),
		});
		expect(response.status).toBe(400);
	});

	it("runs the session workspace's pending reading and refuses another workspace's", async () => {
		const { alice, bob } = await users.pair();
		const postId = await users.inRequest(() =>
			pendingReading(alice.workspaceId),
		);
		const body = { postId, sampleKey: "1h" };
		const foreign = await users.inRequest(() =>
			handleDevInsightsRead({
				env: on,
				request: post(body),
				requireSession: signedIn(bob.workspaceId),
			}),
		);
		expect(foreign.status).toBe(404);
		const own = await users.inRequest(() =>
			handleDevInsightsRead({
				env: on,
				request: post(body),
				requireSession: signedIn(alice.workspaceId),
			}),
		);
		expect(own.status).toBe(200);
		expect(await own.json()).toEqual({
			jobId: `post-metrics-${postId}-1h-1`,
		});
	});
});
