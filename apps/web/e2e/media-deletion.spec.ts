import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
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
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
});

async function upload(page: Page, name: string) {
	const bytes = buildMp4({
		width: 640,
		height: 360,
		durationSeconds: 12,
		extraBytes: 1_000_000,
	});
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "Cooking" }).click(),
	]);
	await chooser.setFiles({
		name,
		mimeType: "video/mp4",
		buffer: Buffer.from(bytes),
	});
	await expect(page.getByText(`Uploaded ${name}.`)).toBeVisible();
}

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

for (const theme of ["light", "dark"] as Theme[]) {
	test(`Delete account says how many videos go from storage and ends on sign-in, ${theme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: "light" });
		await upload(page, "one.mp4");
		await upload(page, "two.mp4");
		const dialog = await openDeleteDialog(page);
		if (theme === "dark") {
			await dialog.getByRole("button", { name: "Cancel" }).click();
			await page.getByRole("switch", { name: "Dark mode" }).click();
			await page.getByRole("button", { name: "Delete account…" }).click();
		}
		await expect(
			dialog.getByText("2 videos are deleted from storage."),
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
