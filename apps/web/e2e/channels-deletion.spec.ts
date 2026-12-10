import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, openSidebar, test } from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const TWO_ACCOUNTS =
	"2 connected accounts are disconnected, and our access to each one is removed.";
const ONE_ACCOUNT =
	"1 connected account is disconnected, and our access to it is removed.";

async function connectFake(page: Page, handle: string) {
	await page.getByRole("button", { name: "Connect account" }).first().click();
	await page
		.getByRole("dialog", { name: "Connect an account" })
		.getByRole("button", { name: "Connect Fake" })
		.click();
	await page.getByLabel("Handle").fill(handle);
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
	await page.waitForLoadState("networkidle");
}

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

async function openDeleteDialog(page: Page) {
	await openSidebar(page);
	await page.getByRole("button", { name: /Account menu/ }).click();
	await page.getByRole("menuitem", { name: "Settings" }).click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Settings" }),
	).toBeVisible();
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Delete account…" }).click();
	const dialog = page.getByRole("dialog", { name: "Delete account" });
	await expect(dialog).toBeVisible();
	return dialog;
}

test("Delete account: one connected account says it is disconnected and our access removed", async ({
	page,
}) => {
	await connectFake(page, "ada");
	const dialog = await openDeleteDialog(page);
	await expect(dialog.getByText(ONE_ACCOUNT)).toBeVisible();
	await expect(dialog).not.toContainText("have no way for us to remove");
});

test("Delete account: two connected accounts say so, with no line for providers that cannot revoke, and axe passes in both themes", async ({
	page,
}) => {
	await connectFake(page, "ada");
	await connectFake(page, "grace");
	const dialog = await openDeleteDialog(page);
	await expect(dialog.getByText(TWO_ACCOUNTS)).toBeVisible();
	await expect(dialog).not.toContainText("have no way for us to remove");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});
