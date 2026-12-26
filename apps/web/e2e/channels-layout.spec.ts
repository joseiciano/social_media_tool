import type { Locator, Page } from "@playwright/test";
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
});

function panelOf(page: Page) {
	return page.getByRole("dialog", { name: "Connect an account" });
}

/** Sign in at the Fake platform as `handle` and come back to /channels. */
async function finishConnect(page: Page, handle: string) {
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill(handle);
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page).toHaveURL(/\/channels\?result=connected/);
	await page.waitForLoadState("networkidle");
}

async function connectFromHeader(page: Page, handle: string) {
	await page.getByRole("button", { name: "Connect account" }).click();
	await panelOf(page).getByRole("button", { name: "Connect Fake" }).click();
	await finishConnect(page, handle);
}

async function connectFromGroup(page: Page, profile: string, handle: string) {
	await page.getByRole("button", { name: `+ Connect to ${profile}` }).click();
	await expect(panelOf(page).getByLabel("Profile")).toHaveText(
		new RegExp(profile),
	);
	await panelOf(page).getByRole("button", { name: "Connect Fake" }).click();
	await finishConnect(page, handle);
}

async function createProfileFromHeader(page: Page, name: string) {
	await page.getByRole("button", { name: "New profile" }).click();
	await page.getByLabel("Profile name").fill(name);
	await page.getByRole("button", { name: "Create profile" }).click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		`Profile ${name} created.`,
	);
}

async function axeBothThemes(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

test("the empty workspace shows the empty state and a Connect account button", async ({
	page,
}) => {
	await expect(page.getByText("No channels yet")).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Connect account" }),
	).toBeVisible();
	await axeBothThemes(page);
});

test("New profile creates a profile, shows its group, and a duplicate name shows the error", async ({
	page,
}) => {
	await createProfileFromHeader(page, "Cooking");
	await expect(page.getByRole("heading", { name: "Cooking" })).toBeVisible();
	await expect(
		page.getByRole("button", { name: "+ Connect to Cooking" }),
	).toBeVisible();
	await page.getByRole("button", { name: "New profile" }).click();
	await page.getByLabel("Profile name").fill("Cooking");
	await page.getByRole("button", { name: "Create profile" }).click();
	await expect(page.locator("#new-profile-error")).toHaveText(
		"A profile with this name already exists.",
	);
	await expect(page.getByLabel("Profile name")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	await axeBothThemes(page);
});

test("cards group by profile with a dashed connect card, and the sidebar filter shows one group", async ({
	page,
}) => {
	await createProfileFromHeader(page, "Cooking");
	await connectFromHeader(page, "ada");
	await connectFromGroup(page, "Cooking", "bo");

	const mine = page.getByRole("region", { name: "My content" });
	const cooking = page.getByRole("region", { name: "Cooking" });
	await expect(mine).toContainText("@ada");
	await expect(mine).not.toContainText("@bo");
	await expect(cooking).toContainText("@bo");
	for (const group of [mine, cooking]) {
		const items = group.getByRole("listitem");
		await expect(items).toHaveCount(2);
		await expect(items.last().getByRole("button")).toHaveText(
			/\+ Connect to (My content|Cooking)/,
		);
	}
	await expect(cooking.getByRole("listitem").first()).toContainText("API");
	await expect(cooking.getByRole("listitem").first()).toContainText("0 queued");
	await expect(cooking.getByRole("listitem").first()).toContainText(
		"Not synced yet",
	);
	await axeBothThemes(page);

	await openSidebar(page);
	await page
		.getByRole("list", { name: "Show profile" })
		.getByRole("link", { name: /Cooking/ })
		.click();
	await expect(page).toHaveURL(/profile=/);
	await expect(page.getByRole("region", { name: "Cooking" })).toBeVisible();
	await expect(page.getByRole("region", { name: "My content" })).toHaveCount(0);
});

test("the connect panel lists platforms, disables the ones not set up, and offers Buffer before a Buffer sign-in", async ({
	page,
}) => {
	await page.getByRole("button", { name: "Connect account" }).click();
	const panel = panelOf(page);
	await expect(panel).toBeVisible();
	for (const name of ["LinkedIn", "X", "TikTok", "YouTube"]) {
		const radio = panel.getByRole("radio", { name: new RegExp(`^${name}`) });
		await expect(radio).toBeDisabled();
		await expect(radio).toHaveAccessibleName(/Not set up on this server/);
	}
	await expect(panel.getByRole("radio", { name: /^Bluesky/ })).toBeEnabled();
	await expect(panel.getByRole("radio", { name: /^Fake/ })).toBeEnabled();
	await expect(panel.getByRole("radio", { name: /^Fake/ })).toBeChecked();
	await expect(
		panel.getByRole("radio", { name: /^Connect directly/ }),
	).toBeChecked();
	await expect(
		panel.getByRole("radio", { name: /^Connect directly/ }),
	).toHaveAccessibleName(/Uses the Fake API\. Includes insights\./);
	const buffer = panel.getByRole("radio", { name: /^Through Buffer/ });
	await expect(buffer).toBeEnabled();
	await expect(buffer).toHaveAccessibleName(
		/Uses your Buffer plan\. No insights\.$/,
	);
	await expect(panel.getByLabel("Account handle (optional)")).toBeVisible();
	await axeBothThemes(page);
});

test("the account handle is passed to the sign-in as a hint", async ({
	page,
}) => {
	await page.getByRole("button", { name: "Connect account" }).click();
	await panelOf(page).getByLabel("Account handle (optional)").fill("ada");
	await panelOf(page).getByRole("button", { name: "Connect Fake" }).click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize.*hint=ada/);
});

test("the connect panel opens from the keyboard, keeps focus inside, closes on Escape and returns focus", async ({
	page,
}) => {
	const trigger = page.getByRole("button", { name: "Connect account" });
	await trigger.focus();
	await page.keyboard.press("Enter");
	const panel = panelOf(page);
	await expect(panel).toBeVisible();
	const inside = () =>
		page.evaluate(() =>
			Boolean(document.activeElement?.closest("dialog[open]")),
		);
	await page.keyboard.press("Tab");
	for (let step = 0; step < 14; step++) {
		expect(await inside(), `focus inside after Tab ${step + 1}`).toBe(true);
		await page.keyboard.press("Tab");
	}
	for (let step = 0; step < 14; step++) {
		await page.keyboard.press("Shift+Tab");
		expect(await inside(), `focus inside after Shift+Tab ${step + 1}`).toBe(
			true,
		);
	}
	await page.keyboard.press("Escape");
	await expect(panel).toBeHidden();
	await expect(trigger).toBeFocused();
});

test("the dashed card opens the panel for its profile and focus returns to that card", async ({
	page,
}) => {
	await createProfileFromHeader(page, "Cooking");
	const dashed = page.getByRole("button", { name: "+ Connect to Cooking" });
	await dashed.click();
	await expect(panelOf(page).getByLabel("Profile")).toHaveText(/Cooking/);
	const cookingId = await panelOf(page)
		.getByRole("option", { name: "Cooking" })
		.getAttribute("value");
	await expect(panelOf(page).getByLabel("Profile")).toHaveValue(
		cookingId ?? "",
	);
	await panelOf(page).getByRole("button", { name: "Close" }).click();
	await expect(dashed).toBeFocused();
});

async function cardTops(cards: Locator) {
	const boxes = await cards.evaluateAll((nodes) =>
		nodes.map((node) => {
			const rect = node.getBoundingClientRect();
			return { top: Math.round(rect.top), left: Math.round(rect.left) };
		}),
	);
	return boxes;
}

test("one card per row on a phone and up to four per row at 1280px, with five cards in one group", async ({
	page,
}) => {
	for (const handle of ["a1", "a2", "a3", "a4"]) {
		await connectFromHeader(page, handle);
	}
	const items = page
		.getByRole("region", { name: "My content" })
		.getByRole("listitem");
	await expect(items).toHaveCount(5);
	const boxes = await cardTops(items);
	const width = page.viewportSize()?.width ?? 0;
	const inFirstRow = boxes.filter((box) => box.top === boxes[0]?.top).length;
	if (width <= 480) expect(inFirstRow).toBe(1);
	else expect(inFirstRow).toBe(4);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth,
		),
	).toBe(true);
	await axeBothThemes(page);
});
