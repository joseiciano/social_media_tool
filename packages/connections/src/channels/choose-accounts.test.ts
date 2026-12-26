import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createKeyRing } from "../crypto/key-ring";
import { completeCallback } from "../oauth/complete-callback";
import { startAuthorization } from "../oauth/start-authorization";
import { makeFakeAuthorizationCode } from "../providers/fake/authorization";
import { createChannel, listChannels } from "../stores/channel-store";
import {
	ChoiceNotFoundError,
	InvalidChoiceSelectionError,
} from "../stores/errors";
import { chooseAccounts } from "./choose-accounts";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const on: Env = { ...env, DEV_ROUTES: "1" };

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

/** Sign in as `who` with the Fake platform and return the callback result. */
async function signIn(ctx: Ctx, who: Person, handle: string, accounts: number) {
	const started = await startAuthorization({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "fake",
		query: new URLSearchParams({
			intent: "connect",
			profile: who.profileId,
			platform: "fake",
		}),
		requestId: "req",
	});
	if (started.kind !== "redirect") throw new Error("expected a redirect");
	const state = new URL(started.location).searchParams.get("state") ?? "";
	return completeCallback({
		env: on,
		keyRing: ctx.keyRing,
		session: who,
		provider: "fake",
		params: new URLSearchParams({
			code: makeFakeAuthorizationCode({ handle, accounts }),
			state,
		}),
		requestId: "req",
	});
}

async function makeChoice(
	ctx: Ctx,
	who: Person,
	handle = "ada",
	accounts = 3,
): Promise<string> {
	const result = await signIn(ctx, who, handle, accounts);
	if (result.outcome.code !== "choose_accounts" || !result.outcome.choiceId) {
		throw new Error(`expected a choice, got ${result.outcome.code}`);
	}
	return result.outcome.choiceId;
}

const choose = (who: Person, choiceId: string, ids: string[]) =>
	chooseAccounts({
		workspaceId: who.workspaceId,
		userId: who.userId,
		choiceId,
		vendorChannelIds: ids,
	});

const vendorId = (account: string) => `fake-channel-${account}`;

const choiceCount = async (workspaceId: string) => {
	const r = await getDb().query(
		"SELECT count(*)::int AS n FROM account_choice WHERE workspace_id = $1",
		[workspaceId],
	);
	return z.number().parse(r.rows[0]?.n);
};

describe("chooseAccounts", () => {
	it("creates the chosen channels in the stored profile and uses the choice up", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await makeChoice(ctx, ctx.alice);
			const channels = await choose(ctx.alice, id, [
				vendorId("ada"),
				vendorId("ada-3"),
			]);
			expect(channels.map((c) => c.handle).sort()).toEqual(["@ada", "@ada-3"]);
			const stored = await listChannels(ctx.alice.workspaceId);
			expect(stored.map((c) => c.handle).sort()).toEqual(["@ada", "@ada-3"]);
			expect(stored.every((c) => c.profileId === ctx.alice.profileId)).toBe(
				true,
			);
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(0);
			await expect(choose(ctx.alice, id, [vendorId("ada-2")])).rejects.toThrow(
				ChoiceNotFoundError,
			);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(2);
		});
	});

	it("rejects an id outside the stored candidates, creates nothing and keeps the choice for a retry", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await makeChoice(ctx, ctx.alice);
			await expect(
				choose(ctx.alice, id, [vendorId("ada"), "fake-channel-zed"]),
			).rejects.toThrow(InvalidChoiceSelectionError);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(1);
			const retry = await choose(ctx.alice, id, [vendorId("ada")]);
			expect(retry).toHaveLength(1);
		});
	});

	it("rejects an account the vendor marked unavailable, even mixed with valid ids", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await makeChoice(ctx, ctx.alice, "limited", 3);
			const limited = vendorId("limited-3");
			await expect(choose(ctx.alice, id, [limited])).rejects.toThrow(
				InvalidChoiceSelectionError,
			);
			await expect(
				choose(ctx.alice, id, [vendorId("limited"), limited]),
			).rejects.toThrow(InvalidChoiceSelectionError);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(1);
			const ok = await choose(ctx.alice, id, [vendorId("limited-2")]);
			expect(ok.map((c) => c.handle)).toEqual(["@limited-2"]);
		});
	});

	it("does not find a choice of another user or another workspace and leaves it intact", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await makeChoice(ctx, ctx.alice);
			const otherUser = { ...ctx.alice, userId: "someone-else" };
			await expect(choose(otherUser, id, [vendorId("ada")])).rejects.toThrow(
				ChoiceNotFoundError,
			);
			await expect(choose(ctx.bob, id, [vendorId("ada")])).rejects.toThrow(
				ChoiceNotFoundError,
			);
			expect(await listChannels(ctx.bob.workspaceId)).toHaveLength(0);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(1);
		});
	});

	it("rejects an empty list and an expired choice", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await makeChoice(ctx, ctx.alice);
			await expect(choose(ctx.alice, id, [])).rejects.toThrow(
				InvalidChoiceSelectionError,
			);
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(1);
			await getDb().query(
				"UPDATE account_choice SET expires_at = now() - interval '1 second' WHERE workspace_id = $1",
				[ctx.alice.workspaceId],
			);
			await expect(choose(ctx.alice, id, [vendorId("ada")])).rejects.toThrow(
				ChoiceNotFoundError,
			);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(0);
		});
	});

	it("rolls back every channel when a later one fails, and keeps the choice", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const id = await makeChoice(ctx, ctx.alice);
			const held = await getDb().query<{ credential_id: string }>(
				"SELECT credential_id FROM account_choice WHERE id = $1",
				[id],
			);
			await createChannel(ctx.alice.workspaceId, {
				profileId: ctx.alice.profileId,
				platform: "fake",
				externalAccountId: "ada-3",
				handle: "@ada-3",
				displayName: "Fake ada-3",
				publishVia: "api",
				credentialId: z.string().parse(held.rows[0]?.credential_id),
				vendorChannelId: vendorId("ada-3"),
			});
			await expect(
				choose(ctx.alice, id, [vendorId("ada"), vendorId("ada-3")]),
			).rejects.toThrow("already");
			const stored = await listChannels(ctx.alice.workspaceId);
			expect(stored.map((c) => c.handle)).toEqual(["@ada-3"]);
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(1);
		});
	});
});

describe("sign-in with accounts that are already connected", () => {
	it("leaves connected accounts out of the stored candidates", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await signIn(ctx, ctx.alice, "ada", 1);
			const id = await makeChoice(ctx, ctx.alice, "ada", 3);
			const row = await getDb().query<{ candidates: { handle: string }[] }>(
				"SELECT candidates FROM account_choice WHERE id = $1",
				[id],
			);
			expect(row.rows[0]?.candidates.map((c) => c.handle)).toEqual([
				"@ada-2",
				"@ada-3",
			]);
		});
	});

	it("connects directly when only one fresh account is left", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await signIn(ctx, ctx.alice, "ada", 1);
			const result = await signIn(ctx, ctx.alice, "ada", 2);
			expect(result.outcome.code).toBe("connected");
			expect(
				(await listChannels(ctx.alice.workspaceId)).map((c) => c.handle).sort(),
			).toEqual(["@ada", "@ada-2"]);
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(0);
		});
	});

	it("reports already_connected and stores no choice when every account is connected", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await signIn(ctx, ctx.alice, "ada", 1);
			const result = await signIn(ctx, ctx.alice, "ada", 1);
			expect(result.outcome).toMatchObject({
				code: "already_connected",
				profileId: ctx.alice.profileId,
			});
			expect(await choiceCount(ctx.alice.workspaceId)).toBe(0);
			expect(await listChannels(ctx.alice.workspaceId)).toHaveLength(1);
		});
	});
});
