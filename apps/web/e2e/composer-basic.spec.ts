import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	createProfileFor,
	expect,
	expectSignedInAs,
	openSidebar,
	test,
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
});

async function connectFake(page: Page, handle: string) {
	await page.goto("/channels");
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Connect account" }).click();
	await page
		.getByRole("dialog", { name: "Connect an account" })
		.getByRole("button", { name: "Connect Fake" })
		.click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill(handle);
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page).toHaveURL(/\/channels\?result=/);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
}

async function upload(page: Page, name: string, durationSeconds: number) {
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "My content" }).click(),
	]);
	await chooser.setFiles({
		name,
		mimeType: "video/mp4",
		buffer: Buffer.from(
			buildMp4({
				width: 640,
				height: 360,
				durationSeconds,
				extraBytes: 200_000,
			}),
		),
	});
	await expect(page.getByText(`Uploaded ${name}.`)).toBeVisible();
}

function newPost(page: Page) {
	return page.locator("#sidebar").getByRole("link", { name: "New post" });
}

async function openComposer(page: Page) {
	await openSidebar(page);
	await newPost(page).click();
	const dialog = page.getByRole("dialog", { name: "New post" });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Schedule" })).toBeVisible();
	return dialog;
}

function dateText(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test("the New post button shows only with an account, on every page, and the composer follows the sidebar profile", async ({
	page,
}) => {
	for (const path of ["/channels", "/queue", "/media", "/insights"]) {
		await page.goto(path);
		await page.waitForLoadState("networkidle");
		await openSidebar(page);
		await expect(newPost(page)).toHaveCount(0);
	}
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@tt",
		profile: "Cooking",
	});
	for (const path of ["/channels", "/queue", "/media", "/insights"]) {
		await page.goto(path);
		await page.waitForLoadState("networkidle");
		await openSidebar(page);
		await expect(newPost(page)).toBeVisible();
	}
	await page.goto("/queue");
	await page.waitForLoadState("networkidle");
	await openSidebar(page);
	await page
		.getByRole("list", { name: "Show profile" })
		.getByRole("link", { name: /Cooking/ })
		.click();
	await page.waitForLoadState("networkidle");
	const dialog = await openComposer(page);
	await expect(dialog.getByRole("radio", { name: "Cooking" })).toBeChecked();
	await expect(
		dialog.getByText("No videos in this profile. Upload one on the"),
	).toBeVisible();
	await expect(page).toHaveURL(/compose=true/);
	await page.reload();
	await expect(page.getByRole("dialog", { name: "New post" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog", { name: "New post" })).toBeHidden();
	await expect(page).not.toHaveURL(/compose/);
});

test("check lines, the Schedule rules and a past time", async ({ page }) => {
	await connectFake(page, "ada");
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@tt",
		reconnect: true,
	});
	await upload(page, "pasta.mp4", 65);
	await upload(page, "long.mp4", 700);
	await page.goto("/queue");
	await page.waitForLoadState("networkidle");
	const dialog = await openComposer(page);
	const schedule = dialog.getByRole("button", { name: "Schedule" });
	await expect(schedule).toBeDisabled();
	await expect(
		dialog.getByText("Pick a video and at least one account."),
	).toBeVisible();

	await dialog.getByRole("checkbox", { name: /@ada/ }).check();
	await dialog.getByRole("checkbox", { name: /@tt/ }).check();
	const checks = dialog.getByRole("list", { name: "Checks" });
	await expect(checks).toContainText("Pick a video");

	await dialog.getByRole("radio", { name: /long\.mp4/ }).check({ force: true });
	await expect(checks).toContainText(/too long/i);
	await dialog
		.getByRole("radio", { name: /pasta\.mp4/ })
		.check({ force: true });
	await expect(dialog.locator("video")).toHaveAttribute("preload", "metadata");
	await expect(checks).toContainText("Fits Fake · 0/500");
	await expect(checks).toContainText("Reconnect TikTok (@tt) first.");
	await expect(schedule).toBeDisabled();
	await expect(dialog.getByText("Fix 2 problems to schedule.")).toBeVisible();

	await dialog.getByRole("checkbox", { name: /@tt/ }).uncheck();
	await expect(schedule).toBeEnabled();
	await dialog.getByLabel("Caption").fill("x".repeat(501));
	await expect(checks).toContainText("Caption too long for Fake (max 500).");
	await expect(schedule).toBeDisabled();
	await dialog.getByLabel("Caption").fill("short");
	await expect(checks).toContainText("Fits Fake · 5/500");
	await expect(schedule).toBeEnabled();

	const yesterday = new Date();
	yesterday.setDate(yesterday.getDate() - 1);
	await dialog.getByLabel("Date").fill(dateText(yesterday));
	await expect(
		dialog.getByText("Choose a time at least a minute from now."),
	).toBeVisible();
	await expect(schedule).toBeDisabled();
	await expect(dialog.getByText("Fix 1 problem to schedule.")).toBeVisible();
});

test("Schedule makes one post for each account once, and the Queue says so", async ({
	page,
}) => {
	await connectFake(page, "ada");
	await connectFake(page, "bob");
	await upload(page, "pasta.mp4", 65);
	await page.goto("/queue");
	await page.waitForLoadState("networkidle");
	await expect(page.getByText("Nothing scheduled")).toBeVisible();
	await page
		.locator("#content")
		.getByRole("link", { name: "New post" })
		.click();
	const dialog = page.getByRole("dialog", { name: "New post" });
	await expect(dialog).toBeVisible();
	await dialog
		.getByRole("radio", { name: /pasta\.mp4/ })
		.check({ force: true });
	await dialog.getByRole("checkbox", { name: /@ada/ }).check();
	await dialog.getByRole("checkbox", { name: /@bob/ }).check();
	await dialog.getByLabel("Caption").fill("Pasta night");
	const checks = dialog.getByRole("list", { name: "Checks" });
	await expect(checks.getByRole("listitem")).toHaveCount(2);
	await expect(checks).toContainText("Fits Fake · 11/500");
	const schedule = dialog.getByRole("button", { name: "Schedule" });
	await expect(schedule).toBeEnabled();
	await schedule.dblclick();
	await expect(page).toHaveURL(/\/queue/);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Scheduled 2 posts.",
	);
	await expect(page).not.toHaveURL(/scheduled=|compose/);
	await expect(page.getByText("Pasta night")).toHaveCount(2);
});

test("keyboard use and axe in both themes", async ({ page }) => {
	await connectFake(page, "ada");
	await upload(page, "pasta.mp4", 65);
	await page.goto("/queue");
	await page.waitForLoadState("networkidle");
	await openSidebar(page);
	const opener = newPost(page);
	await opener.focus();
	await page.keyboard.press("Enter");
	const dialog = page.getByRole("dialog", { name: "New post" });
	await expect(dialog).toBeVisible();
	const video = dialog.getByRole("radio", { name: /pasta\.mp4/ });
	await expect(video).toBeAttached();
	await video.focus();
	await page.keyboard.press("Space");
	await expect(video).toBeChecked();
	await dialog.getByRole("checkbox", { name: /@ada/ }).focus();
	await page.keyboard.press("Space");
	await expect(dialog.getByRole("list", { name: "Checks" })).toContainText(
		"Fits Fake",
	);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await expect(page.locator("main, a, button").first()).toBeVisible();
	const active = await page.evaluate(() => document.activeElement?.tagName);
	expect(active).not.toBe("BODY");
});
