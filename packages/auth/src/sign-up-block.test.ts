import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { describe, expect, it, vi } from "vitest";
import { createAuth } from "./auth";
import { SIGN_UP_BLOCKED_MESSAGE } from "./sign-up-block";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const SECRET = "test-secret-test-secret-test-secret-123";
const ORIGIN = "http://localhost:5173";
const PASSWORD = "correct horse battery";
const BLOCKED = ["DE", "NO", "GB", "IS"];

function uniqueEmail(): string {
	return `block-${crypto.randomUUID()}@example.test`;
}

function authRequest(
	path: string,
	body: unknown,
	country?: string,
	onRefused?: (info: { country: string }) => void,
): Promise<Response> {
	const init: RequestInit = {
		method: "POST",
		headers: { "content-type": "application/json", origin: ORIGIN },
		body: JSON.stringify(body),
		...(country ? { cf: { country } } : {}),
	};
	return withStepDb(config, () =>
		createAuth({
			pool: getDb(),
			secret: SECRET,
			baseURL: ORIGIN,
			signUpBlock: {
				countries: BLOCKED,
				message: SIGN_UP_BLOCKED_MESSAGE,
				onRefused,
			},
		}).handler(new Request(`${ORIGIN}/api/auth${path}`, init)),
	);
}

function signUp(email: string, country?: string, onRefused?: () => void) {
	return authRequest(
		"/sign-up/email",
		{ email, password: PASSWORD, name: email },
		country,
		onRefused,
	);
}

async function userCount(email: string): Promise<number> {
	return withStepDb(config, async () => {
		const result = await getDb().query(
			'SELECT 1 FROM "user" WHERE email = $1',
			[email],
		);
		return result.rows.length;
	});
}

describe("sign-up country block", () => {
	for (const country of ["DE", "NO", "GB"]) {
		it(`refuses sign-up from ${country} with 403 and creates no user`, async () => {
			const email = uniqueEmail();
			const onRefused = vi.fn();
			const response = await signUp(email, country, onRefused);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({
				code: "SIGN_UP_COUNTRY_BLOCKED",
				message: "Social Media Tool is not available in your country yet.",
			});
			expect(await userCount(email)).toBe(0);
			expect(onRefused).toHaveBeenCalledWith({ country });
		});
	}

	it("allows sign-up from a country that is not blocked", async () => {
		const email = uniqueEmail();
		const onRefused = vi.fn();
		const response = await signUp(email, "US", onRefused);
		expect(response.status).toBe(200);
		expect(await userCount(email)).toBe(1);
		expect(onRefused).not.toHaveBeenCalled();
	});

	it("allows sign-up with no country", async () => {
		const email = uniqueEmail();
		const response = await signUp(email);
		expect(response.status).toBe(200);
		expect(await userCount(email)).toBe(1);
	});

	it("does not check sign-in: an existing user signs in from a blocked country", async () => {
		const email = uniqueEmail();
		expect((await signUp(email, "US")).status).toBe(200);
		const response = await authRequest(
			"/sign-in/email",
			{ email, password: PASSWORD },
			"DE",
		);
		expect(response.status).toBe(200);
	});
});
