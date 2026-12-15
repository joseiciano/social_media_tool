import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, test } from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const VIEWPORTS = [
	{ name: "390px", width: 390, height: 844 },
	{ name: "1280px", width: 1280, height: 800 },
];

// Needs BLUESKY_CLIENT_PRIVATE_JWK or a loopback BETTER_AUTH_URL (both true in the e2e setup).
test.beforeEach(async ({ page }) => {
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill("correct horse battery");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	await page.waitForLoadState("networkidle");
});

function panelOf(page: Page) {
	return page.getByRole("dialog", { name: "Connect an account" });
}

for (const viewport of VIEWPORTS) {
	test(`the connect panel names the field "Bluesky handle" for Bluesky at ${viewport.name}`, async ({
		page,
	}) => {
		await page.setViewportSize({
			width: viewport.width,
			height: viewport.height,
		});
		await page.getByRole("button", { name: "Connect account" }).click();
		const panel = panelOf(page);
		await expect(panel.getByLabel("Account handle (optional)")).toBeVisible();

		await panel.getByRole("radio", { name: /^Bluesky/ }).check({ force: true });
		const field = panel.getByLabel("Bluesky handle");
		await expect(field).toBeVisible();
		await expect(field).toHaveAttribute("placeholder", "you.bsky.social");
		await expect(panel.getByLabel("Account handle (optional)")).toHaveCount(0);
		await expect(
			panel.getByRole("button", { name: "Connect Bluesky" }),
		).toBeVisible();
		for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

		await panel.getByRole("radio", { name: /^Fake/ }).check({ force: true });
		await expect(panel.getByLabel("Account handle (optional)")).toBeVisible();
		await expect(panel.getByLabel("Bluesky handle")).toHaveCount(0);
	});
}
