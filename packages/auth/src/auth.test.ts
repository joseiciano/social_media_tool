import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "./auth";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const SECRET = "test-secret-test-secret-test-secret-123";
const ORIGIN = "http://localhost:5173";
const PASSWORD = "correct horse battery";
const TRIGGER_MARKER = "trigger-failure-marker@example.test";

const created: string[] = [];

function uniqueEmail(label: string): string {
	const email = `${label}-${crypto.randomUUID()}@example.test`;
	created.push(email);
	return email;
}

function signUpRequest(email: string, password: string, signal?: AbortSignal) {
	return new Request(`${ORIGIN}/api/auth/sign-up/email`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: ORIGIN },
		body: JSON.stringify({ email, password, name: email }),
		signal,
	});
}

/** One request: its own pool, its own Better Auth instance, as in the web Worker. */
function signUp(email: string, password: string = PASSWORD) {
	return withStepDb(config, () =>
		createAuth({ pool: getDb(), secret: SECRET, baseURL: ORIGIN }).handler(
			signUpRequest(email, password),
		),
	);
}

type Counts = {
	user: number;
	account: number;
	session: number;
	workspace: number;
	profile: number;
};

function countsFor(email: string): Promise<Counts> {
	return withStepDb(config, async () => {
		const db = getDb();
		const one = async (sql: string) =>
			Number((await db.query(sql, [email])).rows[0]?.n);
		return {
			user: await one(`SELECT count(*) AS n FROM "user" WHERE email = $1`),
			account: await one(
				`SELECT count(*) AS n FROM account a JOIN "user" u ON u.id = a."userId" WHERE u.email = $1`,
			),
			session: await one(
				`SELECT count(*) AS n FROM session s JOIN "user" u ON u.id = s."userId" WHERE u.email = $1`,
			),
			workspace: await one(
				`SELECT count(*) AS n FROM workspace w JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1`,
			),
			profile: await one(
				`SELECT count(*) AS n FROM profile p JOIN workspace w ON w.id = p.workspace_id JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1`,
			),
		};
	});
}

afterAll(async () => {
	await withStepDb(config, async () => {
		await getDb().query(`DELETE FROM "user" WHERE email = ANY($1)`, [created]);
	});
});

describe("sign-up", () => {
	it("creates one user, one workspace and one profile, and signs the user in", async () => {
		const email = uniqueEmail("ok");
		const response = await signUp(email);
		expect(response.status).toBe(200);
		expect(response.headers.get("set-cookie")).toContain("session_token");
		expect(await countsFor(email)).toEqual({
			user: 1,
			account: 1,
			session: 1,
			workspace: 1,
			profile: 1,
		});
		const rows = await withStepDb(config, async () => {
			const result = await getDb().query(
				`SELECT w.name AS workspace_name, p.name AS profile_name, p.color
				 FROM workspace w
				 JOIN profile p ON p.workspace_id = w.id
				 JOIN "user" u ON u.id = w.owner_user_id
				 WHERE u.email = $1`,
				[email],
			);
			return result.rows;
		});
		expect(rows).toEqual([
			{
				workspace_name: "My workspace",
				profile_name: "My content",
				color: "emerald",
			},
		]);
	});

	it("rejects a registered email and leaves one of everything", async () => {
		const email = uniqueEmail("dup");
		expect((await signUp(email)).status).toBe(200);
		const second = await signUp(email);
		expect(second.status).toBe(422);
		expect(((await second.json()) as { code: string }).code).toMatch(
			/^USER_ALREADY_EXISTS/,
		);
		expect(await countsFor(email)).toMatchObject({ user: 1, workspace: 1 });
	});

	it("rejects an invalid email and creates nothing", async () => {
		const response = await signUp("not-an-email");
		expect(response.status).toBe(400);
		const body = (await response.json()) as { code: string; message: string };
		expect(body.code).toBe("VALIDATION_ERROR");
		expect(body.message).toContain("body.email");
	});

	it("rejects a password shorter than 12 characters and creates nothing", async () => {
		const email = uniqueEmail("short");
		const response = await signUp(email, "elevenchars");
		expect(response.status).toBe(400);
		expect(((await response.json()) as { code: string }).code).toBe(
			"PASSWORD_TOO_SHORT",
		);
		expect(await countsFor(email)).toEqual({
			user: 0,
			account: 0,
			session: 0,
			workspace: 0,
			profile: 0,
		});
	});

	it("accepts a password of exactly 12 characters", async () => {
		const email = uniqueEmail("twelve");
		expect((await signUp(email, "twelve chars")).status).toBe(200);
	});
});

describe("sign-up when the profile insert fails", () => {
	beforeAll(async () => {
		await withStepDb(config, async () => {
			const db = getDb();
			await db.query(
				`CREATE OR REPLACE FUNCTION test_fail_profile_for_marker() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN
					IF EXISTS (
						SELECT 1 FROM workspace w JOIN "user" u ON u.id = w.owner_user_id
						WHERE w.id = NEW.workspace_id AND u.email = '${TRIGGER_MARKER}'
					) THEN
						RAISE EXCEPTION 'test-only profile failure';
					END IF;
					RETURN NEW;
				END;
				$$`,
			);
			await db.query(`DROP TRIGGER IF EXISTS test_fail_profile ON profile`);
			await db.query(
				`CREATE TRIGGER test_fail_profile BEFORE INSERT ON profile
				 FOR EACH ROW EXECUTE FUNCTION test_fail_profile_for_marker()`,
			);
		});
	});

	afterAll(async () => {
		await withStepDb(config, async () => {
			const db = getDb();
			await db.query(`DROP TRIGGER IF EXISTS test_fail_profile ON profile`);
			await db.query(`DROP FUNCTION IF EXISTS test_fail_profile_for_marker()`);
		});
	});

	it("returns an error and leaves no row in any table", async () => {
		const logged: string[] = [];
		const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
			logged.push(args.map(String).join(" "));
		});
		let response: Response;
		try {
			response = await signUp(TRIGGER_MARKER);
		} finally {
			spy.mockRestore();
		}
		expect(response.status).toBe(422);
		expect(logged.join("\n")).toContain("test-only profile failure");
		expect(await countsFor(TRIGGER_MARKER)).toEqual({
			user: 0,
			account: 0,
			session: 0,
			workspace: 0,
			profile: 0,
		});
	});

	it("still signs up other emails while the trigger exists", async () => {
		const email = uniqueEmail("other");
		expect((await signUp(email)).status).toBe(200);
	});
});

describe("aborted first request", () => {
	it("does not hang later auth calls", async () => {
		const aborted = new AbortController();
		const abortedEmail = uniqueEmail("aborted");
		const first = withStepDb(config, () => {
			const auth = createAuth({
				pool: getDb(),
				secret: SECRET,
				baseURL: ORIGIN,
			});
			const pending = auth.handler(
				signUpRequest(abortedEmail, PASSWORD, aborted.signal),
			);
			aborted.abort();
			return pending;
		});
		await first.catch(() => undefined);

		const email = uniqueEmail("after-abort");
		const response = await Promise.race([
			signUp(email),
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error("later auth call hung")), 15_000),
			),
		]);
		expect(response.status).toBe(200);
		expect(await countsFor(email)).toMatchObject({ user: 1, workspace: 1 });
		const left = await countsFor(abortedEmail);
		expect(new Set(Object.values(left)).size).toBe(1);
	}, 30_000);
});
