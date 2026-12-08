import { readdirSync, readFileSync } from "node:fs";
import { getDb, withStepDb } from "@app/db";
import type { Page } from "@playwright/test";
import { expect, expectSignedInAs, test } from "./fixtures";

const PASSWORD = "correct horse battery";
const dbConfig = {
	connectionString:
		process.env.DATABASE_URL ??
		"postgres://postgres:postgres@postgres:5432/app?sslmode=disable",
	wsProxy: process.env.DB_WS_PROXY ?? "localhost:54321/v1",
};

async function signUp(page: Page) {
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	return email;
}

/** The build gives each server function an id; read it from the server bundle the preview serves. */
function serverFnId(name: string): string {
	const dir = "dist/server/assets";
	for (const file of readdirSync(dir)) {
		if (!file.endsWith(".js")) continue;
		const match = readFileSync(`${dir}/${file}`, "utf8").match(
			new RegExp(`id: "([0-9a-f]{64})",\\s*name: "${name}"`),
		);
		if (match?.[1]) return match[1];
	}
	throw new Error(`${name} server function id not found in the build`);
}

/** The wire format TanStack Start reads: seroval JSON of { data: { email, password }, context: {} }. */
function serovalPayload(email: string, password: string) {
	return {
		t: {
			t: 10,
			i: 0,
			p: {
				k: ["data", "context"],
				v: [
					{
						t: 10,
						i: 1,
						p: {
							k: ["email", "password"],
							v: [
								{ t: 1, s: email },
								{ t: 1, s: password },
							],
						},
						o: 0,
					},
					{ t: 10, i: 2, p: { k: [], v: [] }, o: 0 },
				],
			},
			o: 0,
		},
		f: 127,
		m: [],
	};
}

async function accountRows(email: string): Promise<number> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT count(*) AS n FROM "user" WHERE email = $1`,
			[email],
		);
		return Number(result.rows[0]?.n);
	});
}

test("the requestAccountDeletion server function: signed out 401, wrong password and wrong email delete nothing, the right request signs the user out and blocks sign-in", async ({
	page,
	context,
	baseURL,
}) => {
	const email = await signUp(page);
	const url = `${baseURL}/_serverFn/${serverFnId("requestAccountDeletion")}`;
	const headers = {
		"x-tsr-serverFn": "true",
		"content-type": "application/json",
		origin: new URL(url).origin,
	};
	const call = (typedEmail: string, password: string) =>
		context.request.post(url, {
			headers,
			data: serovalPayload(typedEmail, password),
		});

	const wrongPassword = await call(email, "not the password");
	expect(wrongPassword.status()).toBe(400);
	expect(await wrongPassword.json()).toEqual({
		error: { code: "PASSWORD_INCORRECT", message: "Password is incorrect." },
	});
	const wrongEmail = await call(`x-${email}`, PASSWORD);
	expect(wrongEmail.status()).toBe(400);
	expect((await wrongEmail.json()).error.code).toBe("EMAIL_MISMATCH");
	await page.reload();
	await expectSignedInAs(page, email);
	expect(await accountRows(email)).toBe(1);

	const done = await call(email, PASSWORD);
	expect(done.status()).toBe(200);

	await page.reload();
	await expect(page).toHaveURL(/\/sign-in/);

	const signIn = await context.request.post("/api/auth/sign-in/email", {
		headers: { origin: new URL(url).origin },
		data: { email, password: PASSWORD },
	});
	expect(signIn.ok()).toBe(false);
	expect(signIn.headers()["set-cookie"]).toBeUndefined();

	await context.clearCookies();
	expect((await call(email, PASSWORD)).status()).toBe(401);
});
