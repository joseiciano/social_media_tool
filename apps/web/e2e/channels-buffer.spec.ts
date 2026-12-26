import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, test } from "./fixtures";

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
});

const panelOf = (page: Page) =>
	page.getByRole("dialog", { name: "Connect an account" });
const pickerOf = (page: Page) =>
	page.getByRole("dialog", { name: "Choose accounts to add" });
const bufferCard = (page: Page) =>
	panelOf(page).getByRole("radio", { name: /^Through Buffer/ });

async function axeBothThemes(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

async function openBufferPanel(page: Page) {
	await page.getByRole("button", { name: "Connect account" }).click();
	await expect(panelOf(page)).toBeVisible();
	await bufferCard(page).check({ force: true });
	await expect(bufferCard(page)).toBeChecked();
}

/** Choose "Through Buffer" for Fake and sign in at the Fake Buffer page. */
async function signInToBuffer(page: Page, handle: string, orgs: number) {
	await openBufferPanel(page);
	await panelOf(page).getByRole("button", { name: "Connect Fake" }).click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill(handle);
	await page.getByLabel("Number of Buffer organizations").fill(String(orgs));
	await page.getByRole("button", { name: "Allow" }).click();
}

function channelBox(picker: ReturnType<Page["getByRole"]>, handle: string) {
	return picker.getByRole("checkbox", {
		name: new RegExp(`@${handle}(?![\\w-])`),
	});
}

const cardOf = (page: Page, handle: string) =>
	page
		.getByRole("region", { name: "My content" })
		.getByRole("listitem")
		.filter({ hasText: handle });

test("before a Buffer credential the card says what Buffer costs, with no count", async ({
	page,
}) => {
	await page.getByRole("button", { name: "Connect account" }).click();
	await expect(bufferCard(page)).toBeEnabled();
	await expect(bufferCard(page)).toHaveAccessibleName(
		/Uses your Buffer plan\. No insights\.$/,
	);
	await expect(page.getByText(/Buffer: \d+ of \d+ channels used/)).toHaveCount(
		0,
	);
	await axeBothThemes(page);
});

test("connect a Fake account through Buffer: the card says Buffer and the header counts it", async ({
	page,
}) => {
	await signInToBuffer(page, "ada", 1);
	await expect(page).toHaveURL(/\/channels\?.*choice=/);
	const picker = pickerOf(page);
	await expect(picker).toBeVisible();
	await expect(
		picker.getByText("Buffer channels to add to My content"),
	).toBeVisible();
	await axeBothThemes(page);
	await channelBox(picker, "ada").check();
	await picker.getByRole("button", { name: "Add 1 account" }).click();
	await expect(picker).toBeHidden();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected through Buffer.",
	);
	const card = cardOf(page, "@ada");
	await expect(card).toHaveCount(1);
	await expect(card).toContainText("Buffer");
	await expect(card.getByText("Publishes via")).toHaveText("Publishes via");
	await expect(
		page.getByText(/Buffer:\s*1 of 3\s*channels used/),
	).toBeVisible();
	await expect(page.locator("header, main").getByText("Buffer:")).toBeVisible();
	await axeBothThemes(page);

	await page.getByRole("button", { name: "Connect account" }).click();
	await expect(bufferCard(page)).toHaveAccessibleName(
		/Uses your Buffer plan\. No insights\. 1 of 3 Buffer channels used\.$/,
	);
	await axeBothThemes(page);
});

test("an active Buffer credential skips the Buffer sign-in", async ({
	page,
}) => {
	await signInToBuffer(page, "ada", 1);
	await channelBox(pickerOf(page), "ada").check();
	await pickerOf(page).getByRole("button", { name: "Add 1 account" }).click();
	await expect(pickerOf(page)).toBeHidden();

	await openBufferPanel(page);
	await panelOf(page).getByRole("button", { name: "Connect Fake" }).click();
	await expect(page).not.toHaveURL(/fake-oauth/);
	await expect(page).toHaveURL(/\/channels\?.*choice=/);
	const picker = pickerOf(page);
	await expect(picker).toBeVisible();
	await expect(channelBox(picker, "ada")).toHaveCount(0);
	await expect(channelBox(picker, "ada-2")).toBeVisible();
	await expect(
		picker.getByText(/2 of your Buffer channels are free/),
	).toBeVisible();
});

test("with two Buffer organizations the user picks one first, then its channels", async ({
	page,
}) => {
	await signInToBuffer(page, "ada", 2);
	const picker = pickerOf(page);
	await expect(picker.getByText("Choose an organization")).toBeVisible();
	await expect(picker.getByRole("button", { name: "Continue" })).toBeDisabled();
	await axeBothThemes(page);
	await picker.getByRole("radio", { name: /organization 2/ }).check();
	await picker.getByRole("button", { name: "Continue" }).click();
	await expect(
		picker.getByText("Buffer channels to add to My content"),
	).toBeVisible();
	await expect(channelBox(picker, "ada-o2-1")).toBeVisible();
	await expect(channelBox(picker, "ada-2")).toHaveCount(0);
	await channelBox(picker, "ada-o2-1").check();
	await picker.getByRole("button", { name: "Add 1 account" }).click();
	await expect(cardOf(page, "@ada-o2-1")).toHaveCount(1);
	await expect(cardOf(page, "@ada-o2-1")).toContainText("Buffer");
});

test("when every Buffer channel is used the card is disabled with the reason", async ({
	page,
}) => {
	await signInToBuffer(page, "ada", 1);
	const picker = pickerOf(page);
	for (const handle of ["ada", "ada-2", "ada-3"]) {
		await channelBox(picker, handle).check();
	}
	await picker.getByRole("button", { name: "Add 3 accounts" }).click();
	await expect(picker).toBeHidden();
	await expect(
		page.getByText(/Buffer:\s*3 of 3\s*channels used/),
	).toBeVisible();

	await page.getByRole("button", { name: "Connect account" }).click();
	await expect(bufferCard(page)).toBeDisabled();
	await expect(bufferCard(page)).toHaveAccessibleName(
		/Buffer is not available: all 3 Buffer channels are in use\.$/,
	);
	await axeBothThemes(page);
});

test("a Buffer pick cannot go past the free Buffer channels", async ({
	page,
}) => {
	await signInToBuffer(page, "ada", 1);
	const picker = pickerOf(page);
	for (const handle of ["ada", "ada-2"]) {
		await channelBox(picker, handle).check();
	}
	await picker.getByRole("button", { name: "Add 2 accounts" }).click();
	await expect(picker).toBeHidden();
	await openBufferPanel(page);
	await panelOf(page).getByRole("button", { name: "Connect Fake" }).click();
	const again = pickerOf(page);
	await expect(
		again.getByText(/1 of your Buffer channels is free/),
	).toBeVisible();
	await channelBox(again, "ada-3").check();
	await expect(again.getByRole("checkbox", { name: /@ada-3/ })).toBeChecked();
	await axeBothThemes(page);
});
