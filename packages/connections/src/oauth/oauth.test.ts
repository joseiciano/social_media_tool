import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { z } from "zod";
import { createKeyRing } from "../crypto/key-ring";
import { makeFakeAuthorizationCode } from "../providers/fake/authorization";
import { listChannels } from "../stores/channel-store";
import { hashState } from "./attempt-store";
import { completeCallback } from "./complete-callback";
import { startAuthorization } from "./start-authorization";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const on: Env = { ...env, DEV_ROUTES: "1" };
const off = { ...env, DEV_ROUTES: undefined } as unknown as Env;

async function setup() {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const { alice, bob } = await users.pair();
	const profileOf = (workspaceId: string) =>
		users.inRequest(async () => {
			const r = await getDb().query(
				"SELECT id FROM profile WHERE workspace_id = $1",
				[workspaceId],
			);
			return z.string().parse(r.rows[0]?.id);
		});
	return {
		keyRing,
		alice: { ...alice, profileId: await profileOf(alice.workspaceId) },
		bob: { ...bob, profileId: await profileOf(bob.workspaceId) },
	};
}

type Ctx = Awaited<ReturnType<typeof setup>>;
type Person = Ctx["alice"];

const REQUEST_ID = "req-1";

function start(ctx: Ctx, who: Person, e: Env = on, query = {}) {
	return startAuthorization({
		env: e,
		keyRing: ctx.keyRing,
		session: who,
		provider: "fake",
		query: new URLSearchParams({
			intent: "connect",
			profile: who.profileId,
			platform: "fake",
			...query,
		}),
		requestId: REQUEST_ID,
	});
}

async function begin(ctx: Ctx, who: Person) {
	const result = await start(ctx, who);
	if (result.kind !== "redirect") throw new Error("expected a redirect");
	return new URL(result.location).searchParams.get("state") ?? "";
}

function callback(
	ctx: Ctx,
	who: Person,
	params: Record<string, string>,
	e: Env = on,
) {
	return completeCallback({
		env: e,
		keyRing: ctx.keyRing,
		session: who,
		provider: "fake",
		params: new URLSearchParams(params),
		requestId: REQUEST_ID,
	});
}

const allow = (handle: string, accounts = 1) =>
	makeFakeAuthorizationCode({ handle, accounts });

const attemptCount = async (workspaceId: string) => {
	const r = await getDb().query(
		"SELECT count(*)::int AS n FROM oauth_attempt WHERE workspace_id = $1",
		[workspaceId],
	);
	return z.number().parse(r.rows[0]?.n);
};

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

describe("start", () => {
	it("stores one attempt and redirects to the Fake sign-in with state and the callback uri", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await start(ctx, ctx.alice);
			if (result.kind !== "redirect") throw new Error("expected a redirect");
			const url = new URL(result.location);
			expect(url.pathname).toBe("/__dev/fake-oauth/authorize");
			expect(url.searchParams.get("redirect_uri")).toBe(
				"http://localhost:5173/connect/fake/callback",
			);
			const state = url.searchParams.get("state") ?? "";
			expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
			const rows = await getDb().query(
				"SELECT state_hash, user_id, profile_id, platform, intent FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(rows.rows).toEqual([
				{
					state_hash: await hashState(state),
					user_id: ctx.alice.userId,
					profile_id: ctx.alice.profileId,
					platform: "fake",
					intent: "connect",
				},
			]);
			expect(JSON.stringify(rows.rows)).not.toContain(state);
		});
	});

	it("refuses a provider that is not configured and stores nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await start(ctx, ctx.alice, off);
			expect(result).toMatchObject({
				kind: "result",
				location: "/channels?result=not_configured&provider=fake",
			});
			expect(await attemptCount(ctx.alice.workspaceId)).toBe(0);
		});
	});

	it("refuses a profile of another workspace and a bad query", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const other = await start(ctx, ctx.alice, on, {
				profile: ctx.bob.profileId,
			});
			expect(other).toMatchObject({
				kind: "result",
				outcome: { code: "invalid_request" },
			});
			const bad = await start(ctx, ctx.alice, on, { profile: "nope" });
			expect(bad).toMatchObject({
				kind: "result",
				outcome: { code: "invalid_request" },
			});
			const channel = await start(ctx, ctx.alice, on, {
				channel: crypto.randomUUID(),
			});
			expect(channel).toMatchObject({
				kind: "result",
				outcome: { code: "invalid_request" },
			});
			expect(await attemptCount(ctx.alice.workspaceId)).toBe(0);
		});
	});

	it("deletes the workspace's expired attempts", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await begin(ctx, ctx.alice);
			await getDb().query(
				"UPDATE oauth_attempt SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			await begin(ctx, ctx.alice);
			expect(await attemptCount(ctx.alice.workspaceId)).toBe(1);
		});
	});
});

describe("callback", () => {
	it("creates a credential and one channel, then redirects to /channels", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const state = await begin(ctx, ctx.alice);
			const result = await callback(ctx, ctx.alice, {
				code: allow("ada"),
				state,
			});
			expect(result.location).toBe("/channels?result=connected&provider=fake");
			const channels = await listChannels(ctx.alice.workspaceId);
			expect(channels).toHaveLength(1);
			expect(channels[0]).toMatchObject({
				platform: "fake",
				handle: "@ada",
				publishVia: "api",
				profileId: ctx.alice.profileId,
				status: "active",
			});
			expect(await attemptCount(ctx.alice.workspaceId)).toBe(0);
		});
	});

	it("works once: a replayed state creates nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const state = await begin(ctx, ctx.alice);
			await callback(ctx, ctx.alice, { code: allow("ada"), state });
			const replay = await callback(ctx, ctx.alice, {
				code: allow("bea"),
				state,
			});
			expect(replay.outcome.code).toBe("expired");
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(1);
		});
	});

	it("rejects a state older than 10 minutes", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const state = await begin(ctx, ctx.alice);
			await getDb().query(
				"UPDATE oauth_attempt SET expires_at = now() - interval '1 second' WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			const result = await callback(ctx, ctx.alice, {
				code: allow("ada"),
				state,
			});
			expect(result.outcome.code).toBe("expired");
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
		});
	});

	it("rejects a state from another user's session and uses it up", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const state = await begin(ctx, ctx.alice);
			const stolen = await callback(ctx, ctx.bob, {
				code: allow("ada"),
				state,
			});
			expect(stolen.outcome.code).toBe("expired");
			expect(await listChannels(ctx.bob.workspaceId)).toHaveLength(0);
			const owner = await callback(ctx, ctx.alice, {
				code: allow("ada"),
				state,
			});
			expect(owner.outcome.code).toBe("expired");
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
		});
	});

	it("rejects a missing state and an unknown state", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			expect(
				(await callback(ctx, ctx.alice, { code: allow("ada") })).outcome.code,
			).toBe("expired");
			expect(
				(await callback(ctx, ctx.alice, { code: allow("ada"), state: "zzz" }))
					.outcome.code,
			).toBe("expired");
		});
	});

	it("access_denied creates nothing and shows the cancel code", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const state = await begin(ctx, ctx.alice);
			const result = await callback(ctx, ctx.alice, {
				error: "access_denied",
				state,
			});
			expect(result.location).toBe("/channels?result=cancelled&provider=fake");
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
			const credentials = await getDb().query(
				"SELECT count(*)::int AS n FROM provider_credential WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(credentials.rows[0]?.n).toBe(0);
			expect(logs.some((l) => l.includes('"authorization_cancelled"'))).toBe(
				true,
			);
		});
	});

	it("a bad code is a failed sign-in and creates nothing", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const state = await begin(ctx, ctx.alice);
			const result = await callback(ctx, ctx.alice, { code: "garbage", state });
			expect(result.outcome.code).toBe("failed");
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
		});
	});

	it("connecting the same account again creates no second channel and names the profile", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await callback(ctx, ctx.alice, {
				code: allow("ada"),
				state: await begin(ctx, ctx.alice),
			});
			const again = await callback(ctx, ctx.alice, {
				code: allow("ada"),
				state: await begin(ctx, ctx.alice),
			});
			expect(again.location).toBe(
				`/channels?result=already_connected&provider=fake&in=${ctx.alice.profileId}`,
			);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(1);
		});
	});

	it("the same Fake handle in another workspace connects normally", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await callback(ctx, ctx.alice, {
				code: allow("ada"),
				state: await begin(ctx, ctx.alice),
			});
			const other = await callback(ctx, ctx.bob, {
				code: allow("ada"),
				state: await begin(ctx, ctx.bob),
			});
			expect(other.outcome.code).toBe("connected");
		});
	});

	it("several accounts store one account choice, point to it and create no channel", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await callback(ctx, ctx.alice, {
				code: allow("ada", 3),
				state: await begin(ctx, ctx.alice),
			});
			expect(result.outcome.code).toBe("choose_accounts");
			expect(result.location).toMatch(/^\/channels\?choice=[0-9a-f-]{36}$/);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
			const rows = await getDb().query<{
				id: string;
				credential_id: string | null;
				profile_id: string;
				candidates: unknown[];
			}>(
				"SELECT id, credential_id, profile_id, candidates FROM account_choice WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(rows.rows).toHaveLength(1);
			const row = rows.rows[0];
			expect(result.location).toBe(`/channels?choice=${row?.id}`);
			expect(row?.credential_id).toBeTruthy();
			expect(row?.profile_id).toBe(ctx.alice.profileId);
			expect(row?.candidates).toHaveLength(3);
			expect(JSON.stringify(row?.candidates)).not.toMatch(
				/fake-at-|fake-rt-|fake-code/,
			);
		});
	});

	it("redirects only to /channels with a code from the closed list", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const results = [
				await callback(ctx, ctx.alice, {
					state: "x",
					redirect: "https://evil.test",
				}),
				await callback(ctx, ctx.alice, {
					error: "access_denied",
					state: await begin(ctx, ctx.alice),
				}),
				await callback(ctx, ctx.alice, {
					code: allow("zed"),
					state: await begin(ctx, ctx.alice),
				}),
				await callback(ctx, ctx.alice, {
					code: allow("zed"),
					state: await begin(ctx, ctx.alice),
				}),
				await callback(ctx, ctx.alice, {
					code: "bad",
					state: await begin(ctx, ctx.alice),
				}),
			];
			for (const r of results) {
				expect(r.location).toMatch(
					/^\/channels\?result=[a-z_]+(&provider=fake)?(&in=[0-9a-f-]+)?$/,
				);
			}
		});
	});

	it("stores no token string in oauth_attempt and logs no token or code", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const state = await begin(ctx, ctx.alice);
			const code = allow("ada");
			const rows = await getDb().query(
				"SELECT * FROM oauth_attempt WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(JSON.stringify(rows.rows)).not.toMatch(
				/fake-at-|fake-rt-|fake-code/,
			);
			await callback(ctx, ctx.alice, { code, state });
			const stored = await getDb().query(
				"SELECT secret FROM provider_credential WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			expect(stored.rows).toHaveLength(1);
			const all = logs.join("\n");
			expect(all).not.toContain(code);
			expect(all).not.toContain(state);
			expect(all).not.toMatch(/fake-at-|fake-rt-|fake-code/);
			const events = logs.map((l) => JSON.parse(l) as Record<string, unknown>);
			for (const msg of [
				"authorization_started",
				"authorization_completed",
				"channel_connected",
			]) {
				const line = events.find((e) => e.msg === msg);
				expect(line, msg).toMatchObject({
					provider: "fake",
					workspaceId: ctx.alice.workspaceId,
					requestId: REQUEST_ID,
				});
			}
			expect(
				events.find((e) => e.msg === "authorization_completed"),
			).toHaveProperty("credentialId");
			expect(events.find((e) => e.msg === "channel_connected")).toHaveProperty(
				"channelId",
			);
		});
	});
});
