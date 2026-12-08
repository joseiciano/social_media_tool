import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import type { Pool } from "@neondatabase/serverless";
import { describe, expect, it } from "vitest";
import { createAuth } from "./auth";
import { createAuthOptions } from "./options";
import { RATE_LIMITED_MESSAGE, type RateLimiter } from "./rate-limit";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
/** The Miniflare bindings from vitest.config.ts; the test Worker's generated Env does not list them. */
const bindings = env as unknown as {
	AUTH_IP_LIMIT: RateLimiter;
	SIGNIN_EMAIL_LIMIT: RateLimiter;
};
const SECRET = "test-secret-test-secret-test-secret-123";
const ORIGIN = "http://localhost:5173";
const PASSWORD = "correct horse battery";
const WINDOW_MS = 60_000;
const MIN_SAFE_MS = 10_000;

/** Miniflare counts in fixed windows that start on each whole minute. Start a burst with 10 s or more left. */
async function startBurstInFreshWindow(): Promise<void> {
	const left = WINDOW_MS - (Date.now() % WINDOW_MS);
	if (left < MIN_SAFE_MS) {
		await new Promise((resolve) => setTimeout(resolve, left + 100));
	}
}

function uniqueEmail(): string {
	return `limit-${crypto.randomUUID()}@example.test`;
}

function authRequest(
	path: string,
	body: unknown,
	ip?: string,
): Promise<Response> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		origin: ORIGIN,
	};
	if (ip) headers["cf-connecting-ip"] = ip;
	return withStepDb(config, () =>
		createAuth({
			pool: getDb(),
			secret: SECRET,
			baseURL: ORIGIN,
			rateLimits: {
				ip: bindings.AUTH_IP_LIMIT,
				email: bindings.SIGNIN_EMAIL_LIMIT,
			},
		}).handler(
			new Request(`${ORIGIN}/api/auth${path}`, {
				method: "POST",
				headers,
				body: JSON.stringify(body),
			}),
		),
	);
}

function signIn(email: string, password: string, ip?: string) {
	return authRequest("/sign-in/email", { email, password }, ip);
}

async function expectRateLimited(response: Response) {
	expect(response.status).toBe(429);
	expect(await response.json()).toMatchObject({
		message: RATE_LIMITED_MESSAGE,
	});
}

function uniqueIp(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(3));
	return `10.${bytes.join(".")}`;
}

describe("sign-in rate limits", () => {
	it("blocks the 6th sign-in for one email, but not another email from another IP", async () => {
		await startBurstInFreshWindow();
		const email = uniqueEmail();
		for (let attempt = 1; attempt <= 5; attempt++) {
			expect((await signIn(email, "wrong password 1")).status).toBe(401);
		}
		await expectRateLimited(await signIn(email, "wrong password 1"));
		await expectRateLimited(await signIn(email.toUpperCase(), PASSWORD));

		const other = uniqueEmail();
		const created = await authRequest("/sign-up/email", {
			email: other,
			password: PASSWORD,
			name: other,
		});
		expect(created.status).toBe(200);
		expect((await signIn(other, PASSWORD, uniqueIp())).status).toBe(200);
	}, 60_000);

	it("blocks the 11th sign-in from one IP, and counts each path apart", async () => {
		await startBurstInFreshWindow();
		const ip = uniqueIp();
		for (let attempt = 1; attempt <= 10; attempt++) {
			expect((await signIn(uniqueEmail(), "wrong password 1", ip)).status).toBe(
				401,
			);
		}
		await expectRateLimited(
			await signIn(uniqueEmail(), "wrong password 1", ip),
		);

		const signUp = await authRequest(
			"/sign-up/email",
			{ email: "not-an-email", password: PASSWORD, name: "x" },
			ip,
		);
		expect(signUp.status).not.toBe(429);
	}, 60_000);

	it("blocks the 11th sign-up from one IP", async () => {
		await startBurstInFreshWindow();
		const ip = uniqueIp();
		for (let attempt = 1; attempt <= 10; attempt++) {
			const response = await authRequest(
				"/sign-up/email",
				{ email: "not-an-email", password: PASSWORD, name: "x" },
				ip,
			);
			expect(response.status).not.toBe(429);
		}
		await expectRateLimited(
			await authRequest(
				"/sign-up/email",
				{ email: "not-an-email", password: PASSWORD, name: "x" },
				ip,
			),
		);
	}, 60_000);

	it("skips the IP limit without CF-Connecting-IP and still applies the email limit", async () => {
		await startBurstInFreshWindow();
		for (let attempt = 1; attempt <= 12; attempt++) {
			expect((await signIn(uniqueEmail(), "wrong password 1")).status).toBe(
				401,
			);
		}
		const email = uniqueEmail();
		for (let attempt = 1; attempt <= 5; attempt++) {
			await signIn(email, "wrong password 1");
		}
		await expectRateLimited(await signIn(email, "wrong password 1"));
	}, 60_000);

	it("leaves Better Auth's own limiter off", () => {
		const options = createAuthOptions({
			pool: {} as Pool,
			secret: SECRET,
			baseURL: ORIGIN,
		});
		expect(options.rateLimit.enabled).toBe(false);
	});
});
