import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, openSidebar, test } from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];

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
	await page.getByRole("button", { name: "Connect account" }).click();
	await page
		.getByRole("dialog", { name: "Connect an account" })
		.getByRole("button", { name: "Connect Fake" })
		.click();
	await page.getByLabel("Handle").fill("ada");
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "New profile" }).click();
	await page.getByLabel("Name").fill("Tech");
	await page.getByRole("button", { name: "Create profile" }).click();
	await expect(page.getByTestId("connect-result")).toContainText("Tech");
	await page.waitForLoadState("networkidle");
});

const card = (page: Page) => page.getByRole("button", { name: /^Fake @ada/ });
const stagedCard = (page: Page) => page.locator('li[data-staged="true"]');
const panel = (page: Page) => page.getByRole("dialog", { name: "Fake @ada" });
const group = (page: Page, name: string) => page.getByRole("region", { name });

async function stageMoveToTech(page: Page) {
	await card(page).click();
	await expect(panel(page)).toBeVisible();
	await panel(page)
		.getByRole("button", { name: "Move to another profile" })
		.click();
	await panel(page).getByRole("radio", { name: /Tech/ }).check();
}

test("Save moves the card into the Tech group and the sidebar counts change", async ({
	page,
}) => {
	await stageMoveToTech(page);
	const review = panel(page).getByRole("region", {
		name: "Review changes before you save",
	});
	await expect(review).toBeVisible();
	await expect(review).toContainText("Profile: My content → Tech");
	await expect(review).toContainText(
		"0 scheduled posts move with this account.",
	);
	await expect(stagedCard(page)).toHaveCount(1);
	await expect(stagedCard(page)).toHaveClass(/border-indigo-600/);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await review.getByRole("button", { name: "Save" }).click();
	await expect(panel(page).getByText("Review changes")).toBeHidden();
	await expect(group(page, "Tech").getByText("@ada")).toBeVisible();
	await expect(group(page, "My content").getByText("@ada")).toBeHidden();
	await expect(page.getByTestId("connect-result")).toContainText("to Tech");
	await page.keyboard.press("Escape");
	await openSidebar(page);
	await expect(page.locator("#sidebar")).toContainText(/Tech\s*1/);
	await expect(page.locator("#sidebar")).toContainText(/My content\s*0/);
});

test("Discard leaves the card where it was", async ({ page }) => {
	await stageMoveToTech(page);
	await panel(page).getByRole("button", { name: "Discard" }).click();
	await expect(panel(page).getByText("Review changes")).toBeHidden();
	await expect(stagedCard(page)).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(group(page, "My content").getByText("@ada")).toBeVisible();
	await expect(group(page, "Tech").getByText("@ada")).toBeHidden();
});

test("closing the panel with staged changes keeps nothing", async ({
	page,
}) => {
	await stageMoveToTech(page);
	await page.keyboard.press("Escape");
	await expect(panel(page)).toBeHidden();
	await expect(stagedCard(page)).toHaveCount(0);
	await expect(card(page)).toBeFocused();
	await expect(group(page, "My content").getByText("@ada")).toBeVisible();
});
