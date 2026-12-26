import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	expect,
	expectSignedInAs,
	onlyChannelFor,
	openSidebar,
	test,
} from "./fixtures";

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
});

const card = (page: Page) => page.getByRole("button", { name: /^Fake @ada/ });
const panel = (page: Page) => page.getByRole("dialog", { name: "Fake @ada" });

async function axeBothThemes(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

test("selecting a card opens the panel with three status boxes; reload keeps it; Escape closes it and focus returns to the card", async ({
	page,
}) => {
	await card(page).click();
	await expect(panel(page)).toBeVisible();
	await expect(page).toHaveURL(/selected=/);
	for (const label of ["Status", "Queued posts", "Last sync"]) {
		await expect(panel(page).getByText(label, { exact: true })).toBeVisible();
	}
	await expect(panel(page)).toContainText("Connected");
	await axeBothThemes(page);

	await page.reload();
	await expect(panel(page)).toBeVisible();

	await page.keyboard.press("Escape");
	await expect(panel(page)).toBeHidden();
	await expect(page).not.toHaveURL(/selected=/);

	await card(page).click();
	await expect(panel(page)).toBeVisible();
	await panel(page).getByRole("button", { name: "Close" }).click();
	await expect(card(page)).toBeFocused();
});

test("the panel keeps Tab inside it", async ({ page }) => {
	await card(page).click();
	await expect(panel(page)).toBeVisible();
	for (let step = 0; step < 6; step += 1) {
		await page.keyboard.press("Tab");
		const inside = await page.evaluate(
			() => document.activeElement?.closest("dialog") !== null,
		);
		expect(inside).toBe(true);
	}
});

test("Disconnect asks first; Cancel keeps the account; confirming removes the card, drops the count and revokes once", async ({
	page,
}) => {
	const { credentialId } = await onlyChannelFor(email);
	await card(page).click();
	const disconnect = panel(page).getByRole("button", {
		name: "Disconnect this account",
	});
	await disconnect.click();
	const confirm = panel(page).getByRole("region", {
		name: "Disconnect Fake @ada?",
	});
	await expect(confirm).toContainText("Posts already published stay on Fake.");
	await expect(confirm).toContainText(
		"0 scheduled posts to this account are cancelled.",
	);
	await expect(confirm).not.toContainText("remove the app");
	await axeBothThemes(page);

	await confirm.getByRole("button", { name: "Cancel" }).click();
	await expect(confirm).toBeHidden();
	await expect(disconnect).toBeFocused();
	await expect(card(page)).toBeVisible();

	await disconnect.click();
	await confirm
		.getByRole("button", { name: "Disconnect", exact: true })
		.click();
	await expect(panel(page)).toBeHidden();
	await expect(card(page)).toHaveCount(0);
	await expect(page).not.toHaveURL(/selected=/);
	await expect(
		page.getByRole("heading", { name: "Channels", exact: true }),
	).toBeFocused();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Disconnected Fake @ada.",
	);
	await expect(page.getByText("No channels yet")).toBeVisible();
	await openSidebar(page);
	await expect(
		page.getByRole("list", { name: "Show profile" }).getByRole("link").nth(1),
	).toHaveText("My content0");

	await expect
		.poll(
			async () => {
				const response = await page.request.get(
					`/__dev/fake-platform/calls?credentialId=${credentialId}`,
				);
				const body = (await response.json()) as {
					calls: { call: string }[];
				};
				return body.calls.filter((call) => call.call === "revoke").length;
			},
			{ timeout: 30_000 },
		)
		.toBe(1);
});
