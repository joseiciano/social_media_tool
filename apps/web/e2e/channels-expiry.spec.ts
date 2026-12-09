import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { endSignInInFor, expect, expectSignedInAs, test } from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];

let email = "";

test.beforeEach(async ({ page }) => {
	email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill("correct horse battery");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
});

async function connectAda(page: Page) {
	await page.getByRole("button", { name: "Connect account" }).click();
	const panel = page.getByRole("dialog", { name: "Connect an account" });
	await panel.getByRole("button", { name: "Connect Fake" }).click();
	await page.getByLabel("Handle").fill("ada");
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
}

const banner = (page: Page) =>
	page.getByRole("region", { name: "Accounts that need attention" });

test("a sign-in that ends in 3 days shows the expiry line in the banner; a later end shows nothing", async ({
	page,
}) => {
	await connectAda(page);
	await expect(banner(page)).toHaveCount(0);

	const endsAt = await endSignInInFor(email, 3);
	await page.goto("/channels");
	await expect(banner(page)).toContainText("1 account needs attention.");
	await expect(banner(page)).toContainText(
		/Fake @ada: sign-in expires on .+\. Reconnect/,
	);
	await expect(banner(page).locator("time")).toHaveAttribute(
		"datetime",
		endsAt,
	);
	const shown = await banner(page).locator("time").textContent();
	expect(shown).toBe(
		await page.evaluate(
			(iso) =>
				new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }),
			endsAt,
		),
	);
	await expect(
		banner(page).getByRole("button", { name: "Reconnect Fake @ada" }),
	).toBeVisible();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await endSignInInFor(email, 30);
	await page.goto("/channels");
	await expect(banner(page)).toHaveCount(0);
});
