import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	expect,
	expectSignedInAs,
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
});

function noon(days: number): Date {
	const date = new Date();
	date.setHours(12, 0, 0, 0);
	date.setDate(date.getDate() + days);
	return date;
}

async function seed() {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	const scheduled = await addPostFor(email, {
		handle: "@tt",
		caption: "Pasta tomorrow",
		status: "scheduled",
		scheduledAt: noon(1),
	});
	const published = await addPostFor(email, {
		handle: "@tt",
		caption: "Yesterday bake",
		status: "published",
		scheduledAt: noon(-1),
		externalUrl: "https://www.tiktok.com/@tt/video/1",
	});
	const failed = await addPostFor(email, {
		handle: "@tt",
		caption: "Burnt toast",
		status: "failed",
		scheduledAt: noon(-3),
		errorMessage: "TikTok refused the video.",
	});
	return { scheduled, published, failed };
}

const dialog = (page: Page) =>
	page.getByRole("dialog", { name: "Post details" });

async function openQueue(page: Page, search = "") {
	await page.goto(`/queue${search}`);
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Queue", level: 1 }),
	).toBeVisible();
}

test("a click opens the details of a scheduled post and Escape returns focus to the row", async ({
	page,
}) => {
	await seed();
	await openQueue(page);
	const link = page.getByRole("link", { name: "Pasta tomorrow" });
	await link.click();
	await expect(page).toHaveURL(/post=[0-9a-f-]{36}/);
	await expect(dialog(page)).toBeVisible();
	await expect(dialog(page)).toContainText("Pasta tomorrow");
	await expect(dialog(page).getByText("Scheduled for")).toBeVisible();
	await expect(dialog(page).getByText("TikTok API")).toBeVisible();
	await expect(dialog(page).getByText("Deleted")).toBeVisible();
	await expect(dialog(page).getByText(/^publish-.*-v1$/)).toBeVisible();
	await expect(dialog(page).getByText("Job status")).toBeVisible();
	await expect(dialog(page).getByText("Attempts")).toHaveCount(0);
	await expect(dialog(page).getByRole("link", { name: /View on/ })).toHaveCount(
		0,
	);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Escape");
	await expect(dialog(page)).toBeHidden();
	await expect(page).not.toHaveURL(/post=/);
	await expect(link).toBeFocused();
});

test("Enter opens a published post with a safe link to the platform", async ({
	page,
}) => {
	await seed();
	await openQueue(page);
	await page.getByRole("link", { name: "Yesterday bake" }).focus();
	await page.keyboard.press("Enter");
	await expect(dialog(page)).toBeVisible();
	await expect(dialog(page).getByText("Published at")).toBeVisible();
	const view = dialog(page).getByRole("link", { name: /View on TikTok/ });
	await expect(view).toHaveAttribute(
		"href",
		"https://www.tiktok.com/@tt/video/1",
	);
	await expect(view).toHaveAttribute("target", "_blank");
	await expect(view).toHaveAttribute("rel", "noopener noreferrer");
	await dialog(page).getByRole("button", { name: "Close" }).last().click();
	await expect(dialog(page)).toBeHidden();
});

test("a failed post shows its reason, and an address opens the dialog and returns focus to the heading", async ({
	page,
}) => {
	const { failed } = await seed();
	await openQueue(page, `?post=${failed}`);
	await expect(dialog(page)).toBeVisible();
	await expect(dialog(page)).toContainText("TikTok refused the video.");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Escape");
	await expect(dialog(page)).toBeHidden();
	await expect(
		page.getByRole("heading", { name: "Queue", level: 1 }),
	).toBeFocused();
});

test("a post that does not exist shows a not-found line", async ({ page }) => {
	await seed();
	await openQueue(page, `?post=${crypto.randomUUID()}`);
	await expect(dialog(page)).toContainText("This post was not found.");
	await page.keyboard.press("Escape");
	await expect(dialog(page)).toBeHidden();
});

test("a post of another workspace shows the same not-found line", async ({
	page,
	browser,
}) => {
	const { scheduled } = await seed();
	await page.context().clearCookies();
	const other = await browser.newContext();
	const otherPage = await other.newPage();
	const address = `e2e-${crypto.randomUUID()}@example.test`;
	await otherPage.goto("/sign-up");
	await otherPage.waitForLoadState("networkidle");
	await otherPage.getByLabel("Email").fill(address);
	await otherPage.getByLabel("Password").fill(PASSWORD);
	await otherPage.getByRole("button", { name: "Create account" }).click();
	await expect(otherPage).toHaveURL("/channels");
	await otherPage.goto(`/queue?post=${scheduled}`);
	await otherPage.waitForLoadState("networkidle");
	await expect(dialog(otherPage)).toContainText("This post was not found.");
	await expect(dialog(otherPage)).not.toContainText("Pasta tomorrow");
	await other.close();
});
