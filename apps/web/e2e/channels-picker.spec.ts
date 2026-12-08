import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, test } from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const EXPIRED =
	"This list of accounts has expired or was already used. Connect again.";

test.beforeEach(async ({ page }) => {
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill("correct horse battery");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
});

async function signIn(page: Page, handle: string, accounts: number) {
	await page.getByRole("button", { name: "Connect account" }).click();
	const panel = page.getByRole("dialog", { name: "Connect an account" });
	await panel.getByRole("button", { name: "Connect Fake" }).click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill(handle);
	await page.getByLabel("Number of accounts").fill(String(accounts));
	await page.getByRole("button", { name: "Allow" }).click();
}

async function openPicker(page: Page, handle: string, accounts: number) {
	await signIn(page, handle, accounts);
	await expect(page).toHaveURL(/\/channels\?.*choice=/);
	const picker = page.getByRole("dialog", { name: "Choose accounts to add" });
	await expect(picker).toBeVisible();
	return picker;
}

function accountBox(picker: ReturnType<Page["getByRole"]>, handle: string) {
	return picker.getByRole("checkbox", {
		name: new RegExp(`@${handle}(?![\\w-])`),
	});
}

function cards(page: Page) {
	return page
		.getByRole("region", { name: "My content" })
		.getByRole("list")
		.first()
		.locator(":scope > li")
		.filter({ hasText: "Publishes via" });
}

test("adding both accounts connects them and the used picker link expires", async ({
	page,
}) => {
	const picker = await openPicker(page, "ada", 2);
	const pickerUrl = page.url();
	await accountBox(picker, "ada").check();
	await accountBox(picker, "ada-2").check();
	const add = picker.getByRole("button", { name: "Add 2 accounts" });
	await add.click();
	await expect(picker).toBeHidden();
	await expect(page).not.toHaveURL(/choice=/);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"2 accounts connected.",
	);
	await expect(cards(page).filter({ hasText: "@ada" })).toHaveCount(2);
	await expect(cards(page).filter({ hasText: "@ada-2" })).toHaveCount(1);

	await page.goto(pickerUrl);
	await expect(page.getByTestId("connect-result")).toHaveText(EXPIRED);
	await expect(
		page.getByRole("dialog", { name: "Choose accounts to add" }),
	).toBeHidden();
	await expect(cards(page)).toHaveCount(2);
});

test("adding one of two accounts creates only that account", async ({
	page,
}) => {
	const picker = await openPicker(page, "ada", 2);
	await accountBox(picker, "ada-2").check();
	await picker.getByRole("button", { name: "Add 1 account" }).click();
	await expect(picker).toBeHidden();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
	await expect(cards(page)).toHaveCount(1);
	await expect(cards(page)).toContainText("@ada-2");
});

test("an unavailable account shows its reason, cannot be checked, and the rest can be added", async ({
	page,
}) => {
	const picker = await openPicker(page, "limited", 3);
	const blocked = picker.locator("label").filter({ hasText: "@limited-3" });
	await expect(blocked).toContainText(
		"Cannot be added: Needs a business account",
	);
	await expect(accountBox(picker, "limited-3")).toBeDisabled();
	await expect(accountBox(picker, "limited-2")).toBeEnabled();
	const add = picker.getByRole("button", { name: "Add accounts" });
	await expect(add).toBeDisabled();

	await accountBox(picker, "limited").check();
	await accountBox(picker, "limited-2").check();
	await picker.getByRole("button", { name: "Add 2 accounts" }).click();
	await expect(picker).toBeHidden();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"2 accounts connected.",
	);
	await expect(cards(page)).toHaveCount(2);
	await expect(cards(page).filter({ hasText: "@limited-3" })).toHaveCount(0);
});

test("already connected accounts are not offered again", async ({ page }) => {
	await signIn(page, "ada", 1);
	await expect(page).toHaveURL(/\/channels\?result=/);
	await expect(cards(page)).toHaveCount(1);

	await signIn(page, "ada", 1);
	await expect(page).toHaveURL(/\/channels\?result=/);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"This account is already connected in My content.",
	);
	await expect(page).not.toHaveURL(/choice=/);
	await expect(
		page.getByRole("dialog", { name: "Choose accounts to add" }),
	).toBeHidden();

	await signIn(page, "ada", 2);
	await expect(page).toHaveURL(/\/channels\?result=/);
	await expect(page).not.toHaveURL(/choice=/);
	await expect(
		page.getByRole("dialog", { name: "Choose accounts to add" }),
	).toBeHidden();
	await expect(cards(page)).toHaveCount(2);
	await expect(cards(page).filter({ hasText: "@ada-2" })).toHaveCount(1);
});

test("Cancel closes the picker and creates nothing", async ({ page }) => {
	const picker = await openPicker(page, "ada", 2);
	await accountBox(picker, "ada").check();
	await picker.getByRole("button", { name: "Cancel" }).click();
	await expect(picker).toBeHidden();
	await expect(page).not.toHaveURL(/choice=/);
	await expect(page.getByText("No channels yet")).toBeVisible();
});

test("Escape closes the picker, creates nothing and returns focus to the page", async ({
	page,
}) => {
	const picker = await openPicker(page, "ada", 2);
	await page.keyboard.press("Escape");
	await expect(picker).toBeHidden();
	await expect(page).not.toHaveURL(/choice=/);
	await expect(page.getByText("No channels yet")).toBeVisible();
	const focusInsideClosedDialog = await page.evaluate(
		() => document.activeElement?.closest("dialog[open]") !== null,
	);
	expect(focusInsideClosedDialog).toBe(false);
});

test("the open picker fits the viewport and has no serious axe violations", async ({
	page,
}) => {
	const picker = await openPicker(page, "limited", 3);
	await expect(accountBox(picker, "limited-3")).toBeDisabled();
	const box = await picker.boundingBox();
	const viewport = page.viewportSize();
	expect(box).not.toBeNull();
	expect(viewport).not.toBeNull();
	if (!box || !viewport) return;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
	const overflow = await picker.evaluate(
		(element) => element.scrollWidth - element.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});
