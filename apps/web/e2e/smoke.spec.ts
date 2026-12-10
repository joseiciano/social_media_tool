import { expectNoSeriousAxeViolations } from "./axe";
import { expect, expectSignedInAs, test } from "./fixtures";

test("root page shows the home page to a signed-out visitor", async ({
	page,
}) => {
	const response = await page.goto("/");
	expect(response?.status()).toBe(200);
	await expect(page).toHaveURL("/");
	await expect(
		page.getByRole("heading", { level: 1, name: "Social Media Tool" }),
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
		await expectSignedInAs(page, email);
		await expectNoSeriousAxeViolations(page, theme);
	});
}
