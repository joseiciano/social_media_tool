import { expect, test } from "@playwright/test";
import { expectNoSeriousAxeViolations } from "./axe";

const PASSWORD = "correct horse battery";

function uniqueEmail(): string {
	return `e2e-${crypto.randomUUID()}@example.test`;
}

test("sign-up lands on the home page signed in", async ({ page }) => {
	const email = uniqueEmail();
	await page.goto("/sign-up");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/");
	await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
});

test("sign-up shows errors for an invalid email and a short password", async ({
	page,
}) => {
	await page.goto("/sign-up");
	await page.getByLabel("Email").fill("not-an-email");
	await page.getByLabel("Password").fill("short");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page.getByText("Enter a valid email address.")).toBeVisible();
	await expect(
		page.getByText("Password must be at least 12 characters."),
	).toBeVisible();
	await expect(page).toHaveURL(/\/sign-up$/);
});

test("sign-up for a registered email shows the already-registered message", async ({
	page,
	context,
}) => {
	const email = uniqueEmail();
	await page.goto("/sign-up");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/");
	await context.clearCookies();
	await page.goto("/sign-up");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"This email is already registered. Sign in instead.",
	);
});

for (const theme of ["light", "dark"] as const) {
	test(`sign-up page has no serious axe violations in ${theme} theme`, async ({
		page,
	}) => {
		await page.goto("/sign-up");
		await expectNoSeriousAxeViolations(page, theme);
	});
}
