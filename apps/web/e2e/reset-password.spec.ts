import type { APIRequestContext, Page } from "@playwright/test";
import { expectNoSeriousAxeViolations } from "./axe";
import { expect, test } from "./fixtures";

const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "a brand new password";

/** Server-rendered pages take input before React hydrates and then reset it. Wait for the scripts to settle. */
async function settle(page: Page) {
	await page.waitForLoadState("networkidle");
}

function uniqueEmail(): string {
	return `e2e-${crypto.randomUUID()}@example.test`;
}

async function registerAndSignOut(page: Page, email: string) {
	await page.goto("/sign-up");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(/\/sign-in$/);
}

async function requestResetFromSignIn(page: Page, email: string) {
	await page.goto("/sign-in");
	await page.getByRole("link", { name: "Forgot password?" }).click();
	await expect(page).toHaveURL(/\/forgot-password$/);
	await settle(page);
	await page.getByLabel("Email").fill(email);
	await page.getByRole("button", { name: "Send reset link" }).click();
	await expect(page.getByRole("status")).toContainText(
		`If an account exists for ${email}, we sent a reset link.`,
	);
}

async function emailedLink(
	request: APIRequestContext,
	email: string,
): Promise<string> {
	const response = await request.get(
		`/__dev/mail?to=${encodeURIComponent(email)}`,
	);
	const mail = (await response.json()) as { body: string }[];
	expect(mail).toHaveLength(1);
	const link = mail[0]?.body.match(/https?:\/\/\S+/)?.[0];
	expect(link).toBeTruthy();
	return link ?? "";
}

test("request a reset, open the emailed link, set a password once, sign in with it", async ({
	page,
	request,
}) => {
	const email = uniqueEmail();
	await registerAndSignOut(page, email);
	await requestResetFromSignIn(page, email);

	const link = await emailedLink(request, email);
	expect(
		link.startsWith("http://localhost:4173/api/auth/reset-password/"),
	).toBe(true);
	await page.goto(link);
	await expect(page).toHaveURL(/\/reset-password\?token=/);
	await settle(page);

	await page.getByLabel("New password").fill("short");
	await page.getByRole("button", { name: "Set new password" }).click();
	await expect(
		page.getByText("Password must be at least 12 characters."),
	).toBeVisible();

	await page.getByLabel("New password").fill(NEW_PASSWORD);
	await page.getByRole("button", { name: "Set new password" }).click();
	await expect(page.getByRole("status")).toHaveText(
		"Your password is changed. Sign in with it.",
	);
	await page.getByRole("link", { name: "Sign in" }).click();
	await expect(page).toHaveURL(/\/sign-in$/);
	await settle(page);
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(NEW_PASSWORD);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();

	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page).toHaveURL(/\/sign-in$/);
	await page.goto(link);
	await expect(page).toHaveURL(/\/reset-password\?error=INVALID_TOKEN$/);
	await expect(page.getByRole("alert")).toHaveText(
		"This reset link is invalid or has expired. Request a new one.",
	);
	await expect(
		page.getByRole("link", { name: "Request a new link" }),
	).toBeVisible();
});

test("the request page answers the same for an unknown email", async ({
	page,
	request,
}) => {
	const email = uniqueEmail();
	await requestResetFromSignIn(page, email);
	const response = await request.get(
		`/__dev/mail?to=${encodeURIComponent(email)}`,
	);
	expect(await response.json()).toEqual([]);
});

test("a reset page without a token shows the invalid link message", async ({
	page,
}) => {
	await page.goto("/reset-password");
	await expect(page.getByRole("alert")).toHaveText(
		"This reset link is invalid or has expired. Request a new one.",
	);
});

test("a token the server rejects switches the page to the invalid link view", async ({
	page,
}) => {
	await page.goto("/reset-password?token=not-a-real-token");
	await settle(page);
	await page.getByLabel("New password").fill(NEW_PASSWORD);
	await page.getByRole("button", { name: "Set new password" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"This reset link is invalid or has expired. Request a new one.",
	);
	await expect(page.getByLabel("New password")).toHaveCount(0);
	await expect(
		page.getByRole("link", { name: "Request a new link" }),
	).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
	test(`reset pages have no serious axe violations in ${theme} theme`, async ({
		page,
		request,
	}) => {
		await page.goto("/forgot-password");
		await expectNoSeriousAxeViolations(page, theme);

		const email = uniqueEmail();
		await registerAndSignOut(page, email);
		await requestResetFromSignIn(page, email);
		await expectNoSeriousAxeViolations(page, theme);

		await page.goto(await emailedLink(request, email));
		await expect(page.getByLabel("New password")).toBeVisible();
		await settle(page);
		await expectNoSeriousAxeViolations(page, theme);

		await page.getByLabel("New password").fill("short");
		await page.getByRole("button", { name: "Set new password" }).click();
		await expectNoSeriousAxeViolations(page, theme);

		await page.goto("/reset-password?error=INVALID_TOKEN");
		await expectNoSeriousAxeViolations(page, theme);
	});
}
