import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, onlyChannelFor, test } from "./fixtures";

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

/** The Fake vendor rejects the access token on its next use, like a revoked sign-in. */
async function breakSignIn(page: Page) {
	const { channelId, credentialId } = await onlyChannelFor(email);
	const faults = await page.request.post("/__dev/fake-platform/faults", {
		data: { expireAccess: credentialId },
	});
	expect(faults.ok()).toBe(true);
	const use = await page.request.post("/__dev/fake-platform/use", {
		data: { channelId },
	});
	expect(await use.json()).toEqual({ outcome: "ReconnectNeededError" });
	await page.goto("/channels");
}

async function signInAs(page: Page, handle: string) {
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill(handle);
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page).toHaveURL(/\/channels\?result=/);
}

const banner = (page: Page) =>
	page.getByRole("region", { name: "Accounts that need attention" });

test("an expired sign-in shows the banner and an amber card; Reconnect as the same account clears both", async ({
	page,
}) => {
	await connectAda(page);
	await breakSignIn(page);
	await expect(banner(page)).toContainText("1 account needs attention.");
	await expect(banner(page)).toContainText("Fake @ada");
	const card = page
		.getByRole("listitem")
		.filter({ hasText: "Reconnect needed" });
	await expect(card).toHaveCount(1);
	await expect(card).toHaveClass(/border-amber/);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await banner(page)
		.getByRole("button", { name: "Reconnect Fake @ada" })
		.click();
	await signInAs(page, "ada");
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Reconnected Fake @ada.",
	);
	await expect(banner(page)).toHaveCount(0);
	const group = page.getByRole("region", { name: "My content" });
	const connected = group.getByRole("listitem").filter({ hasText: "@ada" });
	await expect(connected).toContainText("Connected");
	await expect(connected).not.toContainText("Reconnect needed");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("the card's own Reconnect button works too", async ({ page }) => {
	await connectAda(page);
	await breakSignIn(page);
	await page
		.getByRole("listitem")
		.filter({ hasText: "Reconnect needed" })
		.getByRole("button", { name: "Reconnect Fake @ada" })
		.click();
	await signInAs(page, "ada");
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Reconnected Fake @ada.",
	);
});

test("Reconnect as another account changes nothing and says who to sign in as", async ({
	page,
}) => {
	await connectAda(page);
	await breakSignIn(page);
	await banner(page)
		.getByRole("button", { name: "Reconnect Fake @ada" })
		.click();
	await signInAs(page, "grace");
	await expect(page.getByTestId("connect-result")).toHaveText(
		"You signed in as @grace. Sign in as @ada to reconnect this account.",
	);
	await expect(banner(page)).toContainText("1 account needs attention.");
	await expect(
		page
			.getByRole("region", { name: "My content" })
			.getByRole("listitem")
			.filter({ hasText: "@ada" }),
	).toContainText("Reconnect needed");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});
