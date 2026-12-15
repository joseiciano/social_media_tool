import type { Page, Request } from "@playwright/test";
import { expectNoSeriousAxeViolations } from "./axe";
import {
	expect,
	expectSignedInAs,
	openSidebar,
	signOutFromMenu,
	startBurstInFreshWindow,
	test,
} from "./fixtures";

const PASSWORD = "correct horse battery";
const GENERIC_ERROR = "Incorrect email or password.";

function uniqueEmail(): string {
	return `e2e-${crypto.randomUUID()}@example.test`;
}

/** The pages are server-rendered. A field filled before React hydrates is reset, and a click before it sends no request. Wait for the scripts to settle. */
async function settle(page: Page) {
	await page.waitForLoadState("networkidle");
}

async function signUp(page: Page, email: string) {
	await page.goto("/sign-up");
	await settle(page);
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expectSignedInAs(page, email);
}

async function signOut(page: Page) {
	await signOutFromMenu(page);
	await expect(page).toHaveURL(/\/sign-in$/);
}

async function signIn(page: Page, email: string, password = PASSWORD) {
	await settle(page);
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(password);
	await page.getByRole("button", { name: "Sign in" }).click();
}

test("sign up, sign out, sign in, land on the requested page", async ({
	page,
}) => {
	const email = uniqueEmail();
	await signUp(page, email);
	await signOut(page);

	await page.goto("/queue?profile=all");
	await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fqueue%3Fprofile%3Dall$/);
	await signIn(page, email);
	await expect(page).toHaveURL("/queue?profile=all");
	await expectSignedInAs(page, email);
});

test("signed-out visitor to /channels is sent to sign-in and returns to /channels", async ({
	page,
}) => {
	const email = uniqueEmail();
	await signUp(page, email);
	await signOut(page);
	await page.goto("/channels");
	await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fchannels$/);
	await signIn(page, email);
	await expect(page).toHaveURL("/channels");
});

for (const unsafe of [
	"https://evil.example",
	"//evil.example",
	"/\\evil.example",
]) {
	test(`unsafe redirect ${unsafe} goes to /`, async ({ page }) => {
		const email = uniqueEmail();
		await signUp(page, email);
		await signOut(page);
		await page.goto(`/sign-in?redirect=${encodeURIComponent(unsafe)}`);
		await signIn(page, email);
		await expect(page).toHaveURL("/channels");
		await expectSignedInAs(page, email);
	});
}

test("a wrong email and a wrong password show the same generic error", async ({
	page,
}) => {
	const email = uniqueEmail();
	await signUp(page, email);
	await signOut(page);

	await signIn(page, email, "not the password");
	await expect(page.getByRole("alert")).toHaveText(GENERIC_ERROR);
	await page.reload();
	await signIn(page, uniqueEmail());
	await expect(page.getByRole("alert")).toHaveText(GENERIC_ERROR);
});

test("the session cookie has an expiry and is gone after sign-out", async ({
	page,
	context,
}) => {
	await signUp(page, uniqueEmail());
	const cookies = await context.cookies();
	const session = cookies.find((cookie) =>
		cookie.name.includes("session_token"),
	);
	expect(session?.expires ?? -1).toBeGreaterThan(Date.now() / 1000 + 86_400);
	await signOut(page);
	const after = await context.cookies();
	expect(
		after.find(
			(cookie) => cookie.name.includes("session_token") && cookie.value,
		),
	).toBeUndefined();
});

test("a server function answers 401 without a session", async ({
	page,
	context,
}) => {
	await signUp(page, uniqueEmail());
	const serverFnRequest = new Promise<Request>((resolve) => {
		page.on("request", (request) => {
			if (request.url().includes("/_serverFn/")) resolve(request);
		});
	});
	await openSidebar(page);
	await page.getByRole("link", { name: "Queue" }).click();
	await expect(page).toHaveURL(/\/queue$/);
	const captured = await serverFnRequest;
	const url = captured.url();
	const headers = {
		"x-tsr-serverFn": "true",
		origin: new URL(url).origin,
	};

	const signedIn = await context.request.get(url, { headers });
	expect(signedIn.status()).toBe(200);
	await context.clearCookies();
	const signedOut = await context.request.get(url, { headers });
	expect(signedOut.status()).toBe(401);
});

test("the 6th sign-in for one email shows the rate limit message", async ({
	page,
}) => {
	await startBurstInFreshWindow();
	const email = uniqueEmail();
	await page.goto("/sign-in");
	for (let attempt = 1; attempt <= 5; attempt++) {
		await signIn(page, email, "wrong password 1");
		await expect(page.getByRole("alert")).toHaveText(GENERIC_ERROR);
	}
	await signIn(page, email, "wrong password 1");
	await expect(page.getByRole("alert")).toHaveText(
		"Too many attempts. Try again in a minute.",
	);
});

for (const theme of ["light", "dark"] as const) {
	test(`sign-in page has no serious axe violations in ${theme} theme`, async ({
		page,
	}) => {
		await page.goto("/sign-in");
		await expectNoSeriousAxeViolations(page, theme);
	});
}
