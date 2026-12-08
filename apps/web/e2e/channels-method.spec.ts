import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addUnswitchableChannelsFor,
	expect,
	expectSignedInAs,
	test,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const OTHER_PLATFORM_NOTE =
	"To change how this account posts, disconnect it and connect it again.";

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
	await page.waitForLoadState("networkidle");
});

const connectPanel = (page: Page) =>
	page.getByRole("dialog", { name: "Connect an account" });
const picker = (page: Page) =>
	page.getByRole("dialog", { name: "Choose accounts to add" });
const panel = (page: Page, handle: string) =>
	page.getByRole("dialog", { name: `Fake ${handle}` });
const cardOf = (page: Page, handle: string) =>
	page
		.getByRole("region", { name: "My content" })
		.getByRole("listitem")
		.filter({ hasText: handle });

async function axeBothThemes(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

/** Connect a direct Fake account through the connect panel. */
async function connectFake(page: Page, handle: string) {
	await page.getByRole("button", { name: "Connect account" }).click();
	await connectPanel(page)
		.getByRole("button", { name: "Connect Fake" })
		.click();
	await page.getByLabel("Handle").fill(handle);
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
	await page.waitForLoadState("networkidle");
}

/** Sign in to Fake Buffer. Its channels share ids with the direct Fake account of the same handle. */
async function signInToBuffer(page: Page, handle: string) {
	await page.getByRole("button", { name: "Connect account" }).click();
	await connectPanel(page)
		.getByRole("radio", { name: /^Through Buffer/ })
		.check({ force: true });
	await connectPanel(page)
		.getByRole("button", { name: "Connect Fake" })
		.click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill(handle);
	await page.getByLabel("Number of Buffer organizations").fill("1");
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(picker(page)).toBeVisible();
}

async function closePicker(page: Page) {
	await page.keyboard.press("Escape");
	await expect(picker(page)).toBeHidden();
}

const review = (page: Page, handle: string) =>
	panel(page, handle).getByRole("region", {
		name: "Review changes before you save",
	});

test("Fake to Buffer, then Buffer back to Fake through the sign-in", async ({
	page,
}) => {
	await connectFake(page, "ada");
	await signInToBuffer(page, "ada");
	await closePicker(page);

	await cardOf(page, "@ada")
		.getByRole("button", { name: /^Fake @ada/ })
		.click();
	const side = panel(page, "@ada");
	await expect(side).toBeVisible();
	const group = side.getByRole("group", { name: "Publish with" });
	await expect(group.getByRole("radio", { name: /^Fake API/ })).toBeChecked();
	await expect(group.getByText("Current")).toHaveCount(1);

	await group.getByRole("radio", { name: /^Buffer/ }).check({ force: true });
	await expect(
		group.getByText("No insights. 0 of 3 Buffer channels used."),
	).toBeVisible();
	await expect(review(page, "@ada")).toContainText(
		"Publish with: Fake API → Buffer",
	);
	await expect(review(page, "@ada")).toContainText(
		"Uses 1 Buffer channel. Insights stop for this account.",
	);
	await expect(page.locator('li[data-staged="true"]')).toHaveCount(1);
	await axeBothThemes(page);

	await review(page, "@ada").getByRole("button", { name: "Save" }).click();
	await expect(page.getByTestId("connect-result")).toContainText(
		"now posts through Buffer",
	);
	await expect(cardOf(page, "@ada")).toContainText("Buffer");
	await expect(cardOf(page, "@ada").getByText("Publishes via")).toBeVisible();
	await expect(
		page.getByText(/Buffer:\s*1 of 3\s*channels used/),
	).toBeVisible();
	await expect(
		side.getByRole("group", { name: "Publish with" }).getByText("Current"),
	).toHaveCount(1);
	await expect(side.getByRole("radio", { name: /^Buffer/ })).toBeChecked();
	await axeBothThemes(page);

	await side.getByRole("radio", { name: /^Fake API/ }).check({ force: true });
	await expect(review(page, "@ada")).toContainText(
		"Publish with: Buffer → Fake API",
	);
	await expect(review(page, "@ada")).toContainText(
		"Frees 1 Buffer channel. Insights start at the next sync.",
	);
	await axeBothThemes(page);
	await review(page, "@ada").getByRole("button", { name: "Save" }).click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill("ada");
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page.getByTestId("connect-result")).toContainText(
		"now posts through the Fake API",
	);
	await expect(cardOf(page, "@ada")).toContainText("API");
	await expect(cardOf(page, "@ada")).not.toContainText("Buffer");
	// The Buffer credential no channel uses is released, so the header may drop the count.
	await expect(page.getByText(/Buffer:\s*1 of 3\s*channels used/)).toHaveCount(
		0,
	);
});

test("a different account at the sign-in changes nothing", async ({ page }) => {
	await connectFake(page, "ada");
	await signInToBuffer(page, "ada");
	await closePicker(page);
	await cardOf(page, "@ada")
		.getByRole("button", { name: /^Fake @ada/ })
		.click();
	await panel(page, "@ada")
		.getByRole("radio", { name: /^Buffer/ })
		.check({ force: true });
	await review(page, "@ada").getByRole("button", { name: "Save" }).click();
	await expect(page.getByTestId("connect-result")).toContainText(
		"through Buffer",
	);
	await expect(cardOf(page, "@ada")).toContainText("Buffer");

	await panel(page, "@ada")
		.getByRole("radio", { name: /^Fake API/ })
		.check({ force: true });
	await review(page, "@ada").getByRole("button", { name: "Save" }).click();
	await page.getByLabel("Handle").fill("eve");
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page.getByTestId("connect-result")).toContainText(
		"You signed in as @eve",
	);
	await expect(cardOf(page, "@ada")).toContainText("Buffer");
});

test("a Buffer account that is not in Buffer says to connect it first", async ({
	page,
}) => {
	await connectFake(page, "ada");
	await signInToBuffer(page, "zed");
	await closePicker(page);
	await cardOf(page, "@ada")
		.getByRole("button", { name: /^Fake @ada/ })
		.click();
	const side = panel(page, "@ada");
	await side.getByRole("radio", { name: /^Buffer/ }).check({ force: true });
	await expect(
		side.getByText("Connect @ada to Buffer first, then come back."),
	).toBeVisible();
	await expect(
		side.getByRole("region", { name: "Review changes before you save" }),
	).toHaveCount(0);
	await axeBothThemes(page);
});

test("when every Buffer channel is used the Buffer card is disabled with the reason", async ({
	page,
}) => {
	await connectFake(page, "bob");
	await signInToBuffer(page, "ada");
	const list = picker(page);
	for (const handle of ["@ada", "@ada-2", "@ada-3"]) {
		await list
			.getByRole("checkbox", { name: new RegExp(`${handle}(?![\\w-])`) })
			.check();
	}
	await list.getByRole("button", { name: "Add 3 accounts" }).click();
	await expect(picker(page)).toBeHidden();
	await expect(
		page.getByText(/Buffer:\s*3 of 3\s*channels used/),
	).toBeVisible();

	await cardOf(page, "@bob")
		.getByRole("button", { name: /^Fake @bob/ })
		.click();
	const side = panel(page, "@bob");
	await expect(side.getByRole("radio", { name: /^Buffer/ })).toBeDisabled();
	await expect(
		side.getByText(
			"Buffer is not available: all 3 Buffer channels are in use.",
		),
	).toBeVisible();
	await axeBothThemes(page);
});

test("TikTok and LinkedIn cards cannot switch and say how to change it", async ({
	page,
}) => {
	await addUnswitchableChannelsFor(email);
	await page.reload();
	await page.waitForLoadState("networkidle");
	for (const [platform, name] of [
		["tiktok", "TikTok"],
		["linkedin", "LinkedIn"],
	] as const) {
		await page
			.getByRole("button", { name: new RegExp(`^${name} @${platform}-e2e`) })
			.click();
		const side = page.getByRole("dialog", { name: `${name} @${platform}-e2e` });
		await expect(side.getByRole("radio", { name: /^Buffer/ })).toBeDisabled();
		await expect(
			side.getByRole("radio", { name: new RegExp(`^${name} API`) }),
		).toBeChecked();
		await expect(side.getByText(OTHER_PLATFORM_NOTE)).toBeVisible();
		await axeBothThemes(page);
		await page.keyboard.press("Escape");
		await expect(side).toBeHidden();
	}
});
