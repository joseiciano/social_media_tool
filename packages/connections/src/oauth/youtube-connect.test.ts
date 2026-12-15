import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createKeyRing } from "../crypto/key-ring";
import {
	createFakeGoogle,
	FAKE_CHANNEL_1,
	FAKE_CHANNEL_2,
	type FakeChannel,
	type FakeGoogle,
	type FakeGoogleOptions,
} from "../providers/youtube/fake-google";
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

function start(ctx: Ctx, google: FakeGoogle) {
	return startAuthorization({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "youtube",
		query: new URLSearchParams({
			intent: "connect",
			profile: ctx.who.profileId,
			platform: "youtube",
		}),
		requestId: "req-yt",
		fetch: google.fetch,
	});
}

function callback(ctx: Ctx, google: FakeGoogle, params: URLSearchParams) {
	return completeCallback({
		env,
		keyRing: ctx.keyRing,
		session: ctx.who,
		provider: "youtube",
		params,
		requestId: "req-yt",
		fetch: google.fetch,
	});
}

/** One full sign-in: start, the user picks `channel` at Google, the callback runs. */
async function connect(ctx: Ctx, google: FakeGoogle, channel: FakeChannel) {
	const started = await start(ctx, google);
	if (started.kind !== "redirect") throw new Error("expected a redirect");
	const params = google.approve(channel);
	params.set("state", google.stateOf(started.location));
	return { started, done: await callback(ctx, google, params) };
}

function fakeGoogle(options: FakeGoogleOptions = {}) {
	return createFakeGoogle(options);
}

describe("connect YouTube through the app", () => {
	it("start stores the attempt under the state in the Google URL and sends the user to Google", async () => {
		const ctx = await setup();
		const google = fakeGoogle();
		await users.inRequest(async () => {
			const started = await start(ctx, google);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const url = new URL(started.location);
			expect(url.origin).toBe("https://accounts.google.com");
			expect(url.searchParams.get("redirect_uri")).toBe(
				`${env.BETTER_AUTH_URL}/connect/youtube/callback`,
			);
			expect(url.searchParams.get("prompt")).toBe("select_account consent");
			const state = google.stateOf(started.location);
			const rows = await getDb().query(
				"SELECT state_hash, provider, platform, intent FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(rows.rows).toEqual([
				{
					state_hash: await hashState(state),
					provider: "youtube",
					platform: "youtube",
					intent: "connect",
				},
			]);
			expect(google.calls).toEqual([]);
		});
	});

	it("start then callback creates a channel keyed by the channel id", async () => {
		const ctx = await setup();
		const google = fakeGoogle();
		await users.inRequest(async () => {
			const { done } = await connect(ctx, google, FAKE_CHANNEL_1);
			expect(done.location).toBe("/channels?result=connected&provider=youtube");
			const channels = await listChannels(ctx.who.workspaceId);
			expect(channels).toHaveLength(1);
			expect(channels[0]).toMatchObject({
				platform: "youtube",
				provider: "youtube",
				vendorChannelId: FAKE_CHANNEL_1.id,
				handle: "@firstchannel",
				displayName: "First Channel",
				publishVia: "api",
				profileId: ctx.who.profileId,
				status: "active",
			});
		});
	});

	it("a second authorization with another channel adds a second channel with its own credential", async () => {
		const ctx = await setup();
		const google = fakeGoogle();
		await users.inRequest(async () => {
			await connect(ctx, google, FAKE_CHANNEL_1);
			const second = await connect(ctx, google, FAKE_CHANNEL_2);
			expect(second.done.outcome.code).toBe("connected");
			const channels = await listChannels(ctx.who.workspaceId);
			expect(channels.map((c) => c.vendorChannelId).sort()).toEqual([
				FAKE_CHANNEL_1.id,
				FAKE_CHANNEL_2.id,
			]);
			const rows = await getDb().query(
				"SELECT external_account_id FROM provider_credential WHERE workspace_id = $1 AND provider = 'youtube' ORDER BY external_account_id",
				[ctx.who.workspaceId],
			);
			expect(rows.rows.map((r) => r.external_account_id)).toEqual([
				FAKE_CHANNEL_1.id,
				FAKE_CHANNEL_2.id,
			]);
		});
	});

	it("keeps the tokens out of the database in plain text", async () => {
		const ctx = await setup();
		const google = fakeGoogle();
		await users.inRequest(async () => {
			await connect(ctx, google, FAKE_CHANNEL_1);
			const rows = await getDb().query(
				"SELECT encode(secret, 'escape') AS blob FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			const blob = z.string().parse(rows.rows[0]?.blob);
			expect(blob).not.toContain("fake-access");
			expect(blob).not.toContain("fake-refresh");
		});
	});

	it("a token without both scopes creates no credential and no channel", async () => {
		const ctx = await setup();
		const google = fakeGoogle({
			scope: "https://www.googleapis.com/auth/youtube.readonly",
		});
		await users.inRequest(async () => {
			const { done } = await connect(ctx, google, FAKE_CHANNEL_1);
			expect(done.location).toBe("/channels?result=failed&provider=youtube");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
			const rows = await getDb().query(
				"SELECT count(*)::int AS n FROM provider_credential WHERE workspace_id = $1",
				[ctx.who.workspaceId],
			);
			expect(rows.rows[0]).toEqual({ n: 0 });
		});
	});

	it("a cancelled sign-in creates nothing", async () => {
		const ctx = await setup();
		const google = fakeGoogle();
		await users.inRequest(async () => {
			const started = await start(ctx, google);
			if (started.kind !== "redirect") throw new Error("expected a redirect");
			const done = await callback(
				ctx,
				google,
				new URLSearchParams({
					error: "access_denied",
					state: google.stateOf(started.location),
				}),
			);
			expect(done.outcome.code).toBe("cancelled");
			expect(await listChannels(ctx.who.workspaceId)).toHaveLength(0);
			expect(google.calls).toEqual([]);
		});
	});

	it("a callback with an unknown state is expired and calls Google never", async () => {
		const ctx = await setup();
		const google = fakeGoogle();
		await users.inRequest(async () => {
			const done = await callback(
				ctx,
				google,
				new URLSearchParams({ code: "c", state: "unknown-state" }),
			);
			expect(done.outcome.code).toBe("expired");
			expect(google.calls).toEqual([]);
		});
	});
});
