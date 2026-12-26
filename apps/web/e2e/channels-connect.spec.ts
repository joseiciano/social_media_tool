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
});

async function connect(
	page: Page,
	decision: "Allow" | "Deny",
	handle?: string,
) {
	await page.getByRole("button", { name: "Connect account" }).click();
	const panel = page.getByRole("dialog", { name: "Connect an account" });
	await panel.getByRole("button", { name: "Connect Fake" }).click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	if (handle) await page.getByLabel("Handle").fill(handle);
	await page.getByRole("button", { name: decision }).click();
	await expect(page).toHaveURL(/\/channels\?result=/);
}

test("Connect account, Allow: a Connected API card in My content and the sidebar count is 1", async ({
	page,
}) => {
	await connect(page, "Allow", "ada");
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
	const group = page.getByRole("region", { name: "My content" });
	const card = group.getByRole("listitem").filter({ hasText: "@ada" });
	await expect(card).toHaveCount(1);
	await expect(card).toContainText("Fake");
	await expect(card).toContainText("@ada");
	await expect(card).toContainText("Connected");
	await expect(card).toContainText("API");
	await expect(card).toContainText("0 queued");
	await expect(card).toContainText("Not synced yet");
	await openSidebar(page);
	await expect(
		page.getByRole("list", { name: "Show profile" }).getByRole("link").nth(1),
	).toHaveText("My content1");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("Deny shows the cancel message and creates no card", async ({ page }) => {
	await connect(page, "Deny");
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Fake sign-in was cancelled. Nothing was connected.",
	);
	await expect(page.getByText("No channels yet")).toBeVisible();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("connecting the same account again names the profile and adds no card", async ({
	page,
}) => {
	await connect(page, "Allow", "ada");
	await connect(page, "Allow", "ada");
	await expect(page.getByTestId("connect-result")).toHaveText(
		"This account is already connected in My content.",
	);
	await expect(
		page.getByRole("listitem").filter({ hasText: "@ada" }),
	).toHaveCount(1);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("a query string never shows as message text", async ({ page }) => {
	await page.goto("/channels?result=%3Cb%3Ehi%3C%2Fb%3E&provider=nope");
	await expect(page.getByTestId("connect-result")).toHaveText("");
});
