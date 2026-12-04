import { env } from "cloudflare:workers";
import { requireSessionFor } from "@app/auth";
import { afterAll, describe, expect, it } from "vitest";
import { createTestUsers } from "./user-factory";

const users = createTestUsers(env);

afterAll(() => users.cleanup());

describe("two-user harness", () => {
	it("gives each user their own workspace, and requireSessionFor returns it", async () => {
		const { alice, bob } = await users.pair();
		expect(alice.email).not.toBe(bob.email);
		expect(alice.workspaceId).not.toBe(bob.workspaceId);

		const [aliceSession, bobSession] = await Promise.all([
			users.inRequest(({ auth, pool }) =>
				requireSessionFor({ auth, pool, headers: alice.headers }),
			),
			users.inRequest(({ auth, pool }) =>
				requireSessionFor({ auth, pool, headers: bob.headers }),
			),
		]);
		expect(aliceSession).toEqual({
			userId: alice.userId,
			workspaceId: alice.workspaceId,
			email: alice.email,
		});
		expect(bobSession).toEqual({
			userId: bob.userId,
			workspaceId: bob.workspaceId,
			email: bob.email,
		});
	});

	it("cleanup removes the users it created and nothing else", async () => {
		const mine = createTestUsers(env);
		const other = createTestUsers(env);
		const a = await mine.create();
		const b = await other.create();
		await mine.cleanup();
		await expect(
			other.inRequest(({ auth, pool }) =>
				requireSessionFor({ auth, pool, headers: b.headers }),
			),
		).resolves.toMatchObject({ userId: b.userId });
		await expect(
			other.inRequest(({ auth, pool }) =>
				requireSessionFor({ auth, pool, headers: a.headers }),
			),
		).rejects.toThrow();
		await other.cleanup();
	});
});
