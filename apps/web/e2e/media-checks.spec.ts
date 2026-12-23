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

test("a short video shows a green chip with an icon and text", async ({
	page,
}) => {
	const card = await upload(page, "short.mp4", 65);
	const chips = card.getByRole("list", { name: "Platform checks" });
	await expect(chips.getByRole("listitem")).toHaveCount(6);
	const chip = chips.getByRole("listitem").filter({ hasText: "Fake" });
	await expect(chip).toHaveCount(1);
	await expect(chip).toContainText(": fits");
	await expect(chip).toHaveAttribute("title", "Fits Fake");
	await expect(chip.locator("svg")).toHaveCount(1);
	await expect(chip).toHaveClass(/bg-emerald-50/);
	await expect(card.getByText(/^Too long/)).toHaveCount(0);
	await axeBothThemes(page);
});

test("a 700-second video shows a red chip and says why", async ({ page }) => {
	const card = await upload(page, "long.mp4", 700);
	const chips = card.getByRole("list", { name: "Platform checks" });
	const bluesky = chips.getByRole("listitem").filter({ hasText: "Bluesky" });
	await expect(bluesky).toContainText(": does not fit");
	await expect(bluesky).toHaveAttribute(
		"title",
		"Too long for Bluesky (max 3:00)",
	);
	const chip = chips.getByRole("listitem").filter({ hasText: "Fake" });
	await expect(chip).toContainText("Fake");
	await expect(chip).toContainText(": does not fit");
	await expect(chip).toHaveClass(/bg-red-50/);
	await expect(chip.locator("svg")).toHaveCount(1);
	await expect(chip).toHaveAttribute("title", "Too long for Fake (max 10:00)");
	await expect(card.getByText("Too long for Fake (max 10:00)")).toBeVisible();
	await axeBothThemes(page);
});
