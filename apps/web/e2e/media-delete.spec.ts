import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	createProfileFor,
	expect,
	expectSignedInAs,
	test,
	videosFor,
} from "./fixtures";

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

test("Delete asks first, Cancel keeps the card, confirming removes it, says so and moves focus to the heading", async ({
	page,
}) => {
	await upload(page, "clip.mp4");
	await expect(page.getByTestId("video-usage")).toHaveCount(0);
	const card = page.getByRole("listitem").filter({ hasText: "clip.mp4" });
	const dialog = page.getByRole("dialog", { name: "Delete video" });

	await card.getByRole("button", { name: "Delete clip.mp4" }).click();
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText(
		"Delete clip.mp4? The video is removed from storage and cannot be recovered.",
	);
	await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	await expect(card).toBeVisible();
	await expect(
		card.getByRole("button", { name: "Delete clip.mp4" }),
	).toBeFocused();
	expect(await videosFor(email)).toEqual([
		{ name: "clip.mp4", status: "ready" },
	]);

	await card.getByRole("button", { name: "Delete clip.mp4" }).click();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await expect(card).toBeVisible();

	await card.getByRole("button", { name: "Delete clip.mp4" }).click();
	await dialog.getByRole("button", { name: "Delete", exact: true }).click();
	await expect(page.getByTestId("connect-result")).toHaveText("Video deleted.");
	await expect(dialog).toBeHidden();
	await expect(card).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Media" })).toBeFocused();
	expect(await videosFor(email)).toEqual([]);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await page.reload();
	await page.waitForLoadState("networkidle");
	await expect(page.getByText("No videos yet")).toBeVisible();
});
