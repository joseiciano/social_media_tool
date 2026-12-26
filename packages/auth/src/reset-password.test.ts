import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { clearStubMail, createStubTransport, sentStubMail } from "@app/mail";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { createAuth } from "./auth";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const SECRET = "test-secret-test-secret-test-secret-123";
const BASE_URL = "https://app.example.test";
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a brand new password";
const created: string[] = [];

let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	log = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
	clearStubMail();
	vi.restoreAllMocks();
});

afterAll(async () => {
	await withStepDb(config, async () => {
		await getDb().query(`DELETE FROM "user" WHERE email = ANY($1)`, [created]);
	});
});

/** One request on its own pool and Better Auth instance, as in the web Worker. */
function call(
	path: string,
	init: { body?: unknown; method?: string; origin?: string; host?: string },
	withMail: boolean,
) {
	const origin = init.origin ?? BASE_URL;
	return withStepDb(config, () =>
		createAuth({
			pool: getDb(),
			secret: SECRET,
			baseURL: BASE_URL,
			mail: withMail ? createStubTransport() : undefined,
		}).handler(
			new Request(`${init.host ?? BASE_URL}/api/auth${path}`, {
				method: init.method ?? "POST",
				headers: { "content-type": "application/json", origin },
				body: init.body === undefined ? undefined : JSON.stringify(init.body),
				redirect: "manual",
			}),
		),
	);
}

async function signUp(): Promise<string> {
	const email = `reset-${crypto.randomUUID()}@example.test`;
	created.push(email);
	const response = await call(
		"/sign-up/email",
		{ body: { email, password: PASSWORD, name: email } },
		true,
	);
	expect(response.status).toBe(200);
	return email;
}

async function requestReset(email: string, withMail = true) {
	return call(
		"/request-password-reset",
		{ body: { email, redirectTo: "/reset-password" } },
		withMail,
	);
}

function linkInLastMail(): string {
	const mail = sentStubMail().at(-1);
	const link = mail?.body.match(/https?:\/\/\S+/)?.[0];
	if (!link) throw new Error("no link in the last mail");
	return link;
}

/** Follow the emailed link the way a browser would, and return the token it hands to the page. */
async function openLink(link: string): Promise<URL> {
	const response = await withStepDb(config, () =>
		createAuth({
			pool: getDb(),
			secret: SECRET,
			baseURL: BASE_URL,
			mail: createStubTransport(),
		}).handler(new Request(link, { redirect: "manual" })),
	);
	expect(response.status).toBe(302);
	return new URL(response.headers.get("location") ?? "", BASE_URL);
}

function resetWith(token: string, newPassword = NEW_PASSWORD) {
	return call("/reset-password", { body: { newPassword, token } }, true);
}

function signIn(email: string, password: string) {
	return call("/sign-in/email", { body: { email, password } }, true);
}

function expireTokens(email: string) {
	return withStepDb(config, () =>
		getDb().query(
			`UPDATE verification SET "expiresAt" = now() - interval '1 second' WHERE identifier LIKE 'reset-password:%' AND value = (SELECT id FROM "user" WHERE email = $1)`,
			[email],
		),
	);
}

function tokenRows(email: string) {
	return withStepDb(config, async () => {
		const { rows } = await getDb().query(
			`SELECT "expiresAt" FROM verification WHERE identifier LIKE 'reset-password:%' AND value = (SELECT id FROM "user" WHERE email = $1)`,
			[email],
		);
		return rows as { expiresAt: Date }[];
	});
}

describe("with a mail transport", () => {
	it("mails a link that sets a new password once", async () => {
		const email = await signUp();
		expect((await requestReset(email)).status).toBe(200);

		expect(sentStubMail()).toHaveLength(1);
		expect(sentStubMail()[0]?.to).toBe(email);
		const opened = await openLink(linkInLastMail());
		expect(opened.pathname).toBe("/reset-password");
		const token = opened.searchParams.get("token");
		expect(token).toBeTruthy();

		expect((await resetWith(token ?? "")).status).toBe(200);
		expect((await signIn(email, NEW_PASSWORD)).status).toBe(200);
		expect((await signIn(email, PASSWORD)).status).toBe(401);

		const second = await resetWith(token ?? "", "yet another password");
		expect(second.status).toBe(400);
		expect(((await second.json()) as { code: string }).code).toBe(
			"INVALID_TOKEN",
		);
		expect((await signIn(email, NEW_PASSWORD)).status).toBe(200);
		expect((await openLink(linkInLastMail())).searchParams.get("error")).toBe(
			"INVALID_TOKEN",
		);
	});

	it("expires the token after 1 hour", async () => {
		const email = await signUp();
		await requestReset(email);
		const [row] = await tokenRows(email);
		const secondsAhead = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 1000;
		expect(secondsAhead).toBeGreaterThan(3590);
		expect(secondsAhead).toBeLessThanOrEqual(3600);

		const token = (await openLink(linkInLastMail())).searchParams.get("token");
		await expireTokens(email);

		const expiredOpen = await openLink(linkInLastMail());
		expect(expiredOpen.searchParams.get("error")).toBe("INVALID_TOKEN");
		const response = await resetWith(token ?? "");
		expect(response.status).toBe(400);
		expect((await signIn(email, NEW_PASSWORD)).status).toBe(401);
		expect((await signIn(email, PASSWORD)).status).toBe(200);
	});

	it("builds the link on BETTER_AUTH_URL, never on the request host", async () => {
		const email = await signUp();
		const response = await call(
			"/request-password-reset",
			{
				body: { email, redirectTo: "/reset-password" },
				host: "https://evil.example",
			},
			true,
		);
		expect(response.status).toBe(200);
		expect(
			linkInLastMail().startsWith(`${BASE_URL}/api/auth/reset-password/`),
		).toBe(true);
	});

	it("refuses a redirectTo on another host", async () => {
		const email = await signUp();
		const response = await call(
			"/request-password-reset",
			{ body: { email, redirectTo: "https://evil.example/steal" } },
			true,
		);
		expect(response.status).toBe(403);
		expect(sentStubMail()).toHaveLength(0);
	});

	it("answers the same for an unknown email and sends nothing", async () => {
		const known = await signUp();
		const knownResponse = await requestReset(known);
		const knownBody = await knownResponse.json();
		clearStubMail();
		const unknownResponse = await requestReset(
			`nobody-${crypto.randomUUID()}@example.test`,
		);
		expect(unknownResponse.status).toBe(knownResponse.status);
		expect(await unknownResponse.json()).toEqual(knownBody);
		expect(sentStubMail()).toHaveLength(0);
	});
});

describe("with no mail transport", () => {
	it("rejects the request with RESET_PASSWORD_DISABLED and creates no token", async () => {
		const email = await signUp();
		const response = await requestReset(email, false);
		expect(response.status).toBe(400);
		expect(((await response.json()) as { code: string }).code).toBe(
			"RESET_PASSWORD_DISABLED",
		);
		expect(await tokenRows(email)).toEqual([]);
		expect(sentStubMail()).toHaveLength(0);
		expect(log).not.toHaveBeenCalled();
	});
});
