import { expect, test } from "@playwright/test";
import { expectNoSeriousAxeViolations } from "./axe";

test("root page sends a signed-out visitor to sign-in", async ({ page }) => {
	const response = await page.goto("/");
	expect(response?.status()).toBe(200);
	await expect(page).toHaveURL(/\/sign-in\?redirect=%2F$/);
	await expect(
		page.getByRole("heading", { level: 1, name: "Sign in" }),
	).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
	test(`signed-in root page has no serious axe violations in ${theme} theme`, async ({
		page,
	}) => {
		const email = `e2e-${crypto.randomUUID()}@example.test`;
		await page.goto("/sign-up");
		await page.getByLabel("Email").fill(email);
		await page.getByLabel("Password").fill("correct horse battery");
		await page.getByRole("button", { name: "Create account" }).click();
		await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
		await expectNoSeriousAxeViolations(page, theme);
	});
}
