import { expect, test } from "@playwright/test";
import { expectNoSeriousAxeViolations } from "./axe";

test("root page loads", async ({ page }) => {
	const response = await page.goto("/");
	expect(response?.status()).toBe(200);
	await expect(
		page.getByRole("heading", { level: 1, name: "Social Media Tool" }),
	).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
	test(`root page has no serious axe violations in ${theme} theme`, async ({
		page,
	}) => {
		await page.goto("/");
		await expectNoSeriousAxeViolations(page, theme);
	});
}
