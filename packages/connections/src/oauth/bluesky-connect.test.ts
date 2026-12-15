import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createKeyRing } from "../crypto/key-ring";
import {
	createFakePds,
	FAKE_ADA,
	FAKE_GRACE,
	type FakePds,
} from "../providers/bluesky/fake-pds";
import { listChannels } from "../stores/channel-store";
import { hashState } from "./attempt-store";
import { completeCallback } from "./complete-callback";
import { startAuthorization } from "./start-authorization";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

async function setup() {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const { alice } = await users.pair();
	const profileId = await users.inRequest(async () => {
		const r = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[alice.workspaceId],
		);
		return z.string().parse(r.rows[0]?.id);
	});
	return { keyRing, who: { ...alice, profileId } };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function start(ctx: Ctx, fake: FakePds, hint?: string) {
	return startAuthorization({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "bluesky",
		query: new URLSearchParams({
			intent: "connect",
			profile: ctx.who.profileId,
			platform: "bluesky",
			...(hint !== undefined ? { hint } : {}),
		}),
		requestId: "req-bsky",
		fetch: fake.fetch,
	});
}

function callback(ctx: Ctx, fake: FakePds, params: URLSearchParams) {
	return completeCallback({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "bluesky",
		params,
		requestId: "req-bsky",
		fetch: fake.fetch,
	});
}

async function connect(ctx: Ctx, fake: FakePds, hint?: string) {
	const started = await start(ctx, fake, hint);
	if (started.kind !== "redirect") throw new Error("expected a redirect");
	const params = await fake.approve(started.location);
	return { started, params, done: await callback(ctx, fake, params) };
}

describe("connect Bluesky through the app", () => {
	it("start stores the attempt under the state of the library and sends the user to the server", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			const started = await start(ctx, fake, FAKE_ADA.handle);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			expect(new URL(started.location).origin).toBe("https://bsky.social");
			const state = fake.parOf(started.location)?.get("state") ?? "";
			const rows = await getDb().query(
				"SELECT state_hash, provider, platform, intent FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(rows.rows).toEqual([
				{
					state_hash: await hashState(state),
					provider: "bluesky",
					platform: "bluesky",
					intent: "connect",
				},
			]);
			expect(JSON.stringify(rows.rows)).not.toContain(state);
		});
	});

	it("start then callback creates a channel with the DID as vendorChannelId", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			const { done } = await connect(ctx, fake, FAKE_ADA.handle);
			expect(done.location).toBe("/channels?result=connected&provider=bluesky");
			const channels = await listChannels(ctx.who.workspaceId);
			expect(channels).toHaveLength(1);
			expect(channels[0]).toMatchObject({
				platform: "bluesky",
				provider: "bluesky",
				vendorChannelId: FAKE_ADA.did,
				handle: `@${FAKE_ADA.handle}`,
				displayName: "Ada",
				publishVia: "api",
				profileId: ctx.who.profileId,
				status: "active",
			});
		});
	});

	it("works the same for a handle on another server", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			const { done } = await connect(ctx, fake, FAKE_GRACE.handle);
			expect(done.outcome.code).toBe("connected");
			const [channel] = await listChannels(ctx.who.workspaceId);
			expect(channel?.vendorChannelId).toBe(FAKE_GRACE.did);
		});
	});

	it("starts at bsky.social when no handle is typed", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			const { started, done } = await connect(ctx, fake);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			expect(fake.parOf(started.location)?.has("login_hint")).toBe(false);
			expect(done.outcome.code).toBe("connected");
		});
	});

	it("keeps the session out of the database in plain text", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			await connect(ctx, fake, FAKE_ADA.handle);
			const rows = await getDb().query(
				"SELECT encode(secret, 'escape') AS blob FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			const blob = z.string().parse(rows.rows[0]?.blob);
			expect(blob).not.toContain("fake-access");
			expect(blob).not.toContain("fake-refresh");
			expect(blob).not.toContain(FAKE_ADA.did);
		});
	});

	it("a cancelled sign-in creates nothing", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			const started = await start(ctx, fake, FAKE_ADA.handle);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const state = fake.parOf(started.location)?.get("state") ?? "";
			const done = await callback(
				ctx,
				fake,
				new URLSearchParams({ error: "access_denied", state }),
			);
			expect(done.outcome.code).toBe("cancelled");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
		});
	});

	it("an unknown handle sends the user back with a failed result and stores no attempt", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			const result = await start(ctx, fake, "nobody.example.com");
			expect(result).toMatchObject({
				kind: "result",
				location: "/channels?result=failed&provider=bluesky",
			});
			const rows = await getDb().query(
				"SELECT count(*)::int AS n FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(rows.rows[0]).toEqual({ n: 0 });
		});
	});

	it("a typed handle that is not a handle fails before any request", async () => {
		const ctx = await setup();
		const fake = createFakePds();
		await users.inRequest(async () => {
			const result = await start(ctx, fake, "https://evil.example");
			expect(result.location).toBe("/channels?result=failed&provider=bluesky");
			expect(fake.calls).toEqual([]);
		});
	});
});
