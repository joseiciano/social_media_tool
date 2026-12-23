import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { getBufferChannels } from "../../buffer/get-buffer-channels";
import {
	getBufferUsage,
	PLAN_LIMITS_TTL_MS,
	readPlanLimits,
} from "../../buffer/plan-limits";
import { chooseAccounts } from "../../channels/choose-accounts";
import { createKeyRing } from "../../crypto/key-ring";
import { createChoice } from "../../stores/account-choice-store";
import { upsertCredential } from "../../stores/credential-store";
import { BufferLimitReachedError } from "../../stores/errors";
import type { BufferChannelRecord } from "./channels";
import { createFakeBuffer } from "./fake-buffer-http";
import { bufferEnv } from "./test-support";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const xChannel = (n: number): BufferChannelRecord => ({
	id: `buffer-channel-x${n}`,
	name: `xuser${n}`,
	displayName: `X User ${n}`,
	service: "twitter",
	serviceId: `x-user-${n}`,
	isLocked: false,
	isDisconnected: false,
	type: "profile",
});

describe("the real Buffer adapter through connections-core", () => {
	it("lets two channels connect on a plan of 2, refuses the third, and reads the limit once an hour", async () => {
		const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
		const { alice } = await users.pair();
		await users.inRequest(async () => {
			const profileId = z
				.string()
				.parse(
					(
						await getDb().query(
							"SELECT id FROM profile WHERE workspace_id = $1",
							[alice.workspaceId],
						)
					).rows[0]?.id,
				);
			const fake = createFakeBuffer({
				organizations: [{ id: "org-1", name: "Org", limits: { channels: 2 } }],
				channels: { "org-1": [xChannel(1), xChannel(2), xChannel(3)] },
				knownAccessTokens: ["access-1"],
			});
			const stored = await upsertCredential({
				keyRing,
				workspaceId: alice.workspaceId,
				provider: "buffer",
				credential: {
					externalAccountId: "buffer-account-1",
					secret: {
						accessToken: "access-1",
						refreshToken: "refresh-1",
						organizationId: "org-1",
					},
					accessExpiresAt: new Date(Date.now() + 86_400_000),
					refreshExpiresAt: null,
					scopes: ["account:read", "posts:read", "posts:write"],
				},
			});
			let clock = Date.now();
			const deps = {
				env: bufferEnv,
				keyRing,
				fetch: fake.fetch,
				now: () => new Date(clock),
			};
			const planCalls = () =>
				fake.calls.filter((call) => call.operation === "PlanLimits").length;

			expect(await getBufferUsage(deps, alice.workspaceId)).toEqual({
				used: 0,
				limit: 2,
			});
			const list = await getBufferChannels(deps, alice.workspaceId, "x");
			expect(list?.accounts.map((a) => a.vendorChannelId)).toEqual([
				"buffer-channel-x1",
				"buffer-channel-x2",
				"buffer-channel-x3",
			]);
			const choose = async (ids: string[]) =>
				chooseAccounts({
					workspaceId: alice.workspaceId,
					userId: alice.userId,
					choiceId: await createChoice({
						workspaceId: alice.workspaceId,
						userId: alice.userId,
						credentialId: stored.id,
						profileId,
						platform: "x",
						candidates: (list?.accounts ?? []).filter((a) =>
							ids.includes(a.vendorChannelId),
						),
					}),
					vendorChannelIds: ids,
				});

			const created = await choose(["buffer-channel-x1", "buffer-channel-x2"]);
			expect(created.map((c) => c.publishVia)).toEqual(["buffer", "buffer"]);
			await expect(choose(["buffer-channel-x3"])).rejects.toBeInstanceOf(
				BufferLimitReachedError,
			);

			clock += 30 * 60 * 1000;
			expect(await getBufferUsage(deps, alice.workspaceId)).toEqual({
				used: 2,
				limit: 2,
			});
			expect(planCalls()).toBe(1);

			clock += PLAN_LIMITS_TTL_MS;
			expect(await readPlanLimits(deps, alice.workspaceId)).toEqual({
				channels: 2,
			});
			expect(planCalls()).toBe(2);
		});
	});
});
