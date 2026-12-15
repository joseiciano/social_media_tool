import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	createProfileFor,
	expect,
	expectSignedInAs,
	openSidebar,
	test,
} from "./fixtures";

const PASSWORD = "correct horse battery";
let email = "";

test.beforeEach(async ({ page }) => {
	email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	await page.waitForLoadState("networkidle");
	await createProfileFor(email, "Cooking");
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

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

async function addScheduled(count: number) {
	await addChannelFor(email, { platform: "x", handle: "@ada" });
	for (let i = 0; i < count; i++) {
		await addPostFor(email, {
			handle: "@ada",
			caption: `Post ${i}`,
			scheduledAt: inDays(i + 1),
			status: "scheduled",
		});
	}
}

for (const theme of ["light", "dark"] as Theme[]) {
	test(`Delete account says how many scheduled posts are cancelled and ends on sign-in, ${theme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: "light" });
		await addScheduled(3);
		const dialog = await openDeleteDialog(page);
		if (theme === "dark") {
			await dialog.getByRole("button", { name: "Cancel" }).click();
			await page.getByRole("switch", { name: "Dark mode" }).click();
			await page.getByRole("button", { name: "Delete account…" }).click();
		}
		await expect(
			dialog.getByText("3 scheduled posts are cancelled and never publish."),
		).toBeVisible();
		await expectNoSeriousAxeViolations(page, theme);

		await dialog.getByLabel(/^Type .* to confirm$/).fill(email);
		await dialog.getByLabel("Password").fill(PASSWORD);
		await dialog
			.getByRole("button", { name: "Delete account permanently" })
			.click();
		await expect(page).toHaveURL(/\/sign-in\?notice=account-deleted$/);
	});
}

test("Delete account shows no scheduled posts line when none are scheduled", async ({
	page,
}) => {
	await addScheduled(0);
	const dialog = await openDeleteDialog(page);
	await expect(dialog.getByText(/scheduled post/)).toHaveCount(0);
});

test("Delete account says 1 scheduled post is cancelled", async ({ page }) => {
	await addScheduled(1);
	const dialog = await openDeleteDialog(page);
	await expect(
		dialog.getByText("1 scheduled post is cancelled and never publishes."),
	).toBeVisible();
});
