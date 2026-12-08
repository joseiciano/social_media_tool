import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { afterAll, describe, expect, it } from "vitest";
import { createAuth } from "./auth";
import { ACCOUNT_DELETION_PENDING_CODE } from "./sign-in-block";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const SECRET = "test-secret-test-secret-test-secret-123";
const ORIGIN = "http://localhost:5173";
const PASSWORD = "correct horse battery";
const createdIds: string[] = [];

type TestAuth = ReturnType<typeof createAuth>;

const inRequest = <T>(fn: (auth: TestAuth) => Promise<T>) =>
	withStepDb(config, () =>
		fn(createAuth({ pool: getDb(), secret: SECRET, baseURL: ORIGIN })),
	);

const users = {
	async create(label: string) {
		const email = `${label}-${crypto.randomUUID()}@example.test`;
		const { headers, response } = await inRequest((auth) =>
			auth.api.signUpEmail({
				body: { email, password: PASSWORD, name: email },
				returnHeaders: true,
			}),
		);
		const userId = response.user.id;
		createdIds.push(userId);
		const cookie = headers
			.getSetCookie()
			.map((c) => c.split(";")[0])
			.join("; ");
		const rows = await sql(
			"SELECT id AS n FROM workspace WHERE owner_user_id = $1",
			[userId],
		);
		return {
			userId,
			email,
			password: PASSWORD,
			workspaceId: String(rows[0]?.n),
			headers: new Headers({ cookie }),
		};
	},
	inRequest: <T>(fn: (context: { auth: TestAuth }) => Promise<T>) =>
		inRequest((auth) => fn({ auth })),
	cleanup: () => sql('DELETE FROM "user" WHERE id = ANY($1)', [createdIds]),
};

afterAll(() => users.cleanup());

const sql = (text: string, params: unknown[]) =>
	withStepDb(
		config,
		async () => (await getDb().query(text, params)).rows as { n: string }[],
	);

function sessionCount(userId: string) {
	return sql('SELECT count(*) AS n FROM session WHERE "userId" = $1', [userId]);
}

describe("sign-in block", () => {
	it("verifies the password of the signed-in user from their headers", async () => {
		const user = await users.create("verify");
		const ok = await users.inRequest(({ auth }) =>
			auth.api.verifyPassword({
				body: { password: user.password },
				headers: user.headers,
			}),
		);
		expect(ok).toEqual({ status: true });
		await expect(
			users.inRequest(({ auth }) =>
				auth.api.verifyPassword({
					body: { password: "not the password" },
					headers: user.headers,
				}),
			),
		).rejects.toMatchObject({ status: "BAD_REQUEST" });
	});

	it("rejects sign-in with FORBIDDEN and creates no session while deletion is pending", async () => {
		const user = await users.create("blocked");
		await sql(
			"UPDATE workspace SET deletion_requested_at = now() WHERE id = $1",
			[user.workspaceId],
		);
		const before = await sessionCount(user.userId);

		await expect(
			users.inRequest(({ auth }) =>
				auth.api.signInEmail({
					body: { email: user.email, password: user.password },
				}),
			),
		).rejects.toMatchObject({
			status: "FORBIDDEN",
			body: { code: ACCOUNT_DELETION_PENDING_CODE },
		});
		expect(await sessionCount(user.userId)).toEqual(before);

		const response = await users.inRequest(({ auth }) =>
			auth.handler(
				new Request("http://localhost:5173/api/auth/sign-in/email", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: "http://localhost:5173",
					},
					body: JSON.stringify({
						email: user.email,
						password: user.password,
					}),
				}),
			),
		);
		expect(response.status).toBe(403);
		expect(response.headers.get("set-cookie")).toBeNull();
	});

	it("still signs in a user whose workspace has no pending deletion", async () => {
		const user = await users.create("fine");
		const signedIn = await users.inRequest(({ auth }) =>
			auth.api.signInEmail({
				body: { email: user.email, password: user.password },
			}),
		);
		expect(signedIn.user.id).toBe(user.userId);
	});
});
