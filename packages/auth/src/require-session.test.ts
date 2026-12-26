import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { afterAll, describe, expect, it } from "vitest";
import { createAuth } from "./auth";
import { SESSION_LIFETIME_SECONDS } from "./options";
import { requireSessionFor } from "./require-session";
import { SIGN_IN_FAILED_MESSAGE } from "./sign-in-errors";
import { UnauthenticatedError } from "./unauthenticated-error";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const SECRET = "test-secret-test-secret-test-secret-123";
const ORIGIN = "http://localhost:5173";
const PASSWORD = "correct horse battery";
const created: string[] = [];

function inRequest<T>(fn: (auth: ReturnType<typeof createAuth>) => Promise<T>) {
	return withStepDb(config, () =>
		fn(createAuth({ pool: getDb(), secret: SECRET, baseURL: ORIGIN })),
	);
}

function post(path: string, body: unknown): Request {
	return new Request(`${ORIGIN}/api/auth${path}`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: ORIGIN },
		body: JSON.stringify(body),
	});
}

function cookieFrom(response: Response): string {
	const header = response.headers.get("set-cookie") ?? "";
	return header.split(/,(?=\s*[^;,=\s]+=)/)[0]?.split(";")[0] ?? "";
}

async function signUp(label: string) {
	const email = `${label}-${crypto.randomUUID()}@example.test`;
	created.push(email);
	const response = await inRequest((auth) =>
		auth.handler(
			post("/sign-up/email", { email, password: PASSWORD, name: email }),
		),
	);
	expect(response.status).toBe(200);
	return { email, cookie: cookieFrom(response) };
}

function resolve(headers: Headers) {
	return inRequest((auth) =>
		requireSessionFor({ auth, pool: getDb(), headers }),
	);
}

afterAll(async () => {
	await withStepDb(config, async () => {
		await getDb().query(`DELETE FROM "user" WHERE email = ANY($1)`, [created]);
	});
});

describe("requireSessionFor", () => {
	it("returns the user id, workspace id and email for a valid cookie", async () => {
		const { email, cookie } = await signUp("ok");
		const session = await resolve(new Headers({ cookie }));
		const workspace = await withStepDb(config, async () => {
			const result = await getDb().query(
				`SELECT w.id FROM workspace w JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1`,
				[email],
			);
			return result.rows[0]?.id;
		});
		expect(Object.keys(session).sort()).toEqual([
			"email",
			"userId",
			"workspaceId",
		]);
		expect(session.email).toBe(email);
		expect(session.workspaceId).toBe(workspace);
	});

	it("rejects with no cookie", async () => {
		await expect(resolve(new Headers())).rejects.toBeInstanceOf(
			UnauthenticatedError,
		);
	});

	it("rejects a forged cookie", async () => {
		await expect(
			resolve(
				new Headers({ cookie: "better-auth.session_token=forged.value" }),
			),
		).rejects.toBeInstanceOf(UnauthenticatedError);
	});

	it("rejects an expired session", async () => {
		const { email, cookie } = await signUp("expired");
		await withStepDb(config, async () => {
			await getDb().query(
				`UPDATE session SET "expiresAt" = now() - interval '1 minute'
				 WHERE "userId" = (SELECT id FROM "user" WHERE email = $1)`,
				[email],
			);
		});
		await expect(resolve(new Headers({ cookie }))).rejects.toBeInstanceOf(
			UnauthenticatedError,
		);
	});

	it("rejects a session for a deleted user", async () => {
		const { email, cookie } = await signUp("deleted");
		await withStepDb(config, async () => {
			await getDb().query(`DELETE FROM "user" WHERE email = $1`, [email]);
		});
		await expect(resolve(new Headers({ cookie }))).rejects.toBeInstanceOf(
			UnauthenticatedError,
		);
	});
});

describe("sign-in", () => {
	it("signs in with a persistent cookie and signs out", async () => {
		const { email } = await signUp("signin");
		const response = await inRequest((auth) =>
			auth.handler(post("/sign-in/email", { email, password: PASSWORD })),
		);
		expect(response.status).toBe(200);
		const setCookie = response.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("session_token");
		expect(setCookie).toContain(`Max-Age=${SESSION_LIFETIME_SECONDS}`);
		const cookie = cookieFrom(response);
		expect((await resolve(new Headers({ cookie }))).email).toBe(email);

		const out = await inRequest((auth) =>
			auth.handler(
				new Request(`${ORIGIN}/api/auth/sign-out`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: ORIGIN,
						cookie,
					},
					body: "{}",
				}),
			),
		);
		expect(out.status).toBe(200);
		await expect(resolve(new Headers({ cookie }))).rejects.toBeInstanceOf(
			UnauthenticatedError,
		);
	});

	it("answers a wrong email and a wrong password the same way", async () => {
		const { email } = await signUp("wrong");
		const wrongPassword = await inRequest((auth) =>
			auth.handler(
				post("/sign-in/email", { email, password: "not the password" }),
			),
		);
		const wrongEmail = await inRequest((auth) =>
			auth.handler(
				post("/sign-in/email", {
					email: `nobody-${crypto.randomUUID()}@example.test`,
					password: PASSWORD,
				}),
			),
		);
		expect(wrongPassword.status).toBe(401);
		expect(wrongEmail.status).toBe(401);
		expect(await wrongPassword.json()).toEqual(await wrongEmail.json());
		expect(SIGN_IN_FAILED_MESSAGE).toBe("Incorrect email or password.");
	});
});
