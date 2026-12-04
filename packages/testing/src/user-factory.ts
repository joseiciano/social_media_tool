import { createAuth } from "@app/auth";
import { getDb, withStepDb } from "@app/db";
import type { Pool } from "@neondatabase/serverless";

export const TEST_AUTH_SECRET = "test-secret-test-secret-test-secret-123";
export const TEST_AUTH_ORIGIN = "http://localhost:5173";
const TEST_PASSWORD = "correct horse battery";

export type TestDbEnv = { DATABASE_URL: string; DB_WS_PROXY: string };

export type TestUser = {
	userId: string;
	workspaceId: string;
	email: string;
	password: string;
	/** Headers carrying the session cookie, ready for requireSessionFor. */
	headers: Headers;
};

export type TestUsers = {
	/** Create one user and their workspace. Each call uses a unique email. */
	create(label?: string): Promise<TestUser>;
	/** Two users, each with their own workspace, for isolation tests. */
	pair(): Promise<{ alice: TestUser; bob: TestUser }>;
	/** Run `fn` in a request-style scope with a Better Auth instance on the scope's pool. */
	inRequest<T>(
		fn: (context: {
			auth: ReturnType<typeof createAuth>;
			pool: Pool;
		}) => Promise<T>,
	): Promise<T>;
	/** Delete the users this factory created, with their sessions, workspaces and profiles. */
	cleanup(): Promise<void>;
};

function sessionCookie(headers: Headers): string {
	const pairs = headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0])
		.filter((pair): pair is string => Boolean(pair));
	return pairs.join("; ");
}

/**
 * User factory for server-side tests. Users are made through `auth.api` calls,
 * which skip the IP rate limit. Cleanup only deletes this factory's users, so
 * test files can run in parallel against one database.
 */
export function createTestUsers(env: TestDbEnv): TestUsers {
	const config = {
		connectionString: env.DATABASE_URL,
		wsProxy: env.DB_WS_PROXY,
	};
	const userIds: string[] = [];

	function inRequest<T>(
		fn: (context: {
			auth: ReturnType<typeof createAuth>;
			pool: Pool;
		}) => Promise<T>,
	): Promise<T> {
		return withStepDb(config, () => {
			const pool = getDb();
			const auth = createAuth({
				pool,
				secret: TEST_AUTH_SECRET,
				baseURL: TEST_AUTH_ORIGIN,
			});
			return fn({ auth, pool });
		});
	}

	async function create(label = "user"): Promise<TestUser> {
		const email = `${label}-${crypto.randomUUID()}@example.test`;
		return inRequest(async ({ auth, pool }) => {
			const { headers, response } = await auth.api.signUpEmail({
				body: { email, password: TEST_PASSWORD, name: email },
				returnHeaders: true,
			});
			const userId = response.user.id;
			userIds.push(userId);
			const workspace = await pool.query(
				`SELECT id FROM workspace WHERE owner_user_id = $1`,
				[userId],
			);
			const workspaceId = workspace.rows[0]?.id;
			if (typeof workspaceId !== "string") {
				throw new Error("Test user has no workspace");
			}
			return {
				userId,
				workspaceId,
				email,
				password: TEST_PASSWORD,
				headers: new Headers({ cookie: sessionCookie(headers) }),
			};
		});
	}

	return {
		create,
		async pair() {
			const alice = await create("alice");
			const bob = await create("bob");
			return { alice, bob };
		},
		inRequest,
		async cleanup() {
			if (userIds.length === 0) return;
			const ids = userIds.splice(0);
			await withStepDb(config, async () => {
				await getDb().query(`DELETE FROM "user" WHERE id = ANY($1)`, [ids]);
			});
		},
	};
}
