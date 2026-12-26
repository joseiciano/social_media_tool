import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { createProfileFor, expect, expectSignedInAs, test } from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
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

async function upload(page: Page, name: string, durationSeconds: number) {
	const bytes = buildMp4({
		width: 640,
		height: 360,
		durationSeconds,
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
	return page.getByRole("listitem").filter({ hasText: name });
}

async function axeBothThemes(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

test("a short mp4 shows a green LinkedIn chip, and a 31-minute one a red chip", async ({
	page,
}) => {
	const card = await upload(page, "short.mp4", 65);
	const chips = card.getByRole("list", { name: "Platform checks" });
	const chip = chips.getByRole("listitem").filter({ hasText: "LinkedIn" });
	await expect(chip).toHaveCount(1);
	await expect(chip).toContainText(": fits");
	await expect(chip).toHaveAttribute("title", "Fits LinkedIn");
	await expect(chip.locator("svg")).toHaveCount(1);
	await expect(chip).toHaveClass(/bg-emerald-50/);

	const long = await upload(page, "long.mp4", 31 * 60);
	const longChip = long
		.getByRole("list", { name: "Platform checks" })
		.getByRole("listitem")
		.filter({ hasText: "LinkedIn" });
	await expect(longChip).toContainText(": does not fit");
	await expect(longChip).toHaveAttribute(
		"title",
		/^Too long for LinkedIn \(max 30:00\)/,
	);
	await axeBothThemes(page);
});
