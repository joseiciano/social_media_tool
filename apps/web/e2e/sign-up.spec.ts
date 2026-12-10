import { expectNoSeriousAxeViolations } from "./axe";
import { expect, expectSignedInAs, test } from "./fixtures";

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
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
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
	await expect(page).toHaveURL("/channels");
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

for (const theme of ["light", "dark"] as const) {
	test(`sign-up from a blocked country shows the message in place of the form error in ${theme} theme`, async ({
		page,
	}) => {
		await page.route("**/api/auth/sign-up/email", (route) =>
			route.fulfill({
				status: 403,
				contentType: "application/json",
				body: JSON.stringify({
					code: "SIGN_UP_COUNTRY_BLOCKED",
					message: "Social Media Tool is not available in your country yet.",
				}),
			}),
		);
		await page.goto("/sign-up");
		await page.getByLabel("Email").fill(uniqueEmail());
		await page.getByLabel("Password").fill(PASSWORD);
		await page.getByRole("button", { name: "Create account" }).click();
		await expect(page.getByRole("alert")).toHaveText(
			"Social Media Tool is not available in your country yet.",
		);
		await expect(page).toHaveURL(/\/sign-up$/);
		await expectNoSeriousAxeViolations(page, theme);
	});
}
