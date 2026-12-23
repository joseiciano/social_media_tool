import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	addReadingFor,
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
});

function daysAgo(days: number): Date {
	return new Date(Date.now() - days * 86_400_000 - 3_600_000);
}

async function publish(
	handle: string,
	days: number,
	reading: {
		views: number | null;
		likes: number | null;
		comments: number | null;
	},
) {
	const id = await addPostFor(email, {
		handle,
		caption: `post ${handle} ${days}`,
		status: "published",
		scheduledAt: daysAgo(days),
	});
	await addReadingFor(id, reading);
}

async function seed() {
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addChannelFor(email, {
		platform: "linkedin",
		handle: "@li",
		profile: "Cooking",
	});
	await publish("@tt", 2, { views: 1000, likes: 100, comments: 10 });
	await publish("@tt", 20, { views: 500, likes: 50, comments: null });
	await publish("@li", 5, { views: 200, likes: 20, comments: null });
	await publish("@tt", 40, { views: 800, likes: 40, comments: null });
	await publish("@tt", 60, { views: 1, likes: 1, comments: 1 });
	await publish("@li", 3, { views: null, likes: null, comments: null });
}

const tile = (page: Page, name: string) =>
	page
		.locator("dl > div")
		.filter({ has: page.getByText(name, { exact: true }) });

const figure = (page: Page, name: string) =>
	tile(page, name).locator("dd").first();

async function openInsights(page: Page, search = "") {
	await page.goto(`/insights${search}`);
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Insights", level: 1 }),
	).toBeVisible();
}

test("a workspace with no channel keeps the empty state", async ({ page }) => {
	await openInsights(page);
	await expect(page.getByText("No insights yet")).toBeVisible();
});

test("the tiles sum the latest readings and compare with the previous range", async ({
	page,
}) => {
	await seed();
	await openInsights(page, "?profile=all&range=30");
	await expect(
		page.getByText(
			"All profiles. Direct channels only. Buffer channels do not share metrics.",
		),
	).toBeVisible();
	await expect(figure(page, "Views")).toHaveText("1,700");
	await expect(tile(page, "Views")).toContainText("+113% vs previous 30 days");
	await expect(figure(page, "Likes")).toHaveText("170");
	await expect(figure(page, "Comments")).toHaveText("10");
	await expect(tile(page, "Comments")).toContainText(
		"No posts in the previous 30 days",
	);
	await expect(figure(page, "Posts published")).toHaveText("4");
	await expect(tile(page, "Posts published")).toContainText(
		"+300% vs previous 30 days",
	);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await openInsights(page, "?range=7");
	await expect(figure(page, "Views")).toHaveText("1,200");
	await expect(figure(page, "Posts published")).toHaveText("3");
	await openInsights(page, "?range=90");
	await expect(figure(page, "Views")).toHaveText("2,501");
});

test("a profile filters the tiles and a missing number is a dash", async ({
	page,
}) => {
	await seed();
	await openInsights(page, "?range=30");
	await openSidebar(page);
	await page
		.getByRole("link", { name: /^Cooking/ })
		.first()
		.click();
	await expect(page).toHaveURL(/profile=/);
	await expect(page.getByText("Cooking. Direct channels only.")).toBeVisible();
	await expect(figure(page, "Views")).toHaveText("200");
	await expect(tile(page, "Comments")).toContainText("No data");
	await expect(tile(page, "Comments")).toContainText("Nothing to compare yet");
	await expect(figure(page, "Posts published")).toHaveText("2");
});

test("a range with no published post says so", async ({ page }) => {
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await openInsights(page, "?range=7");
	await expect(
		page.getByText("No published posts in All profiles."),
	).toBeVisible();
	await expect(tile(page, "Views")).toContainText("No data");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("the range select changes the address and announces the range", async ({
	page,
}) => {
	await seed();
	await openInsights(page);
	await page.getByLabel("Range").selectOption("7");
	await expect(page).toHaveURL(/range=7/);
	await expect(page.getByText("Showing the last 7 days.")).toBeVisible();
	await expect(figure(page, "Views")).toHaveText("1,200");
	await page.getByLabel("Range").selectOption("30");
	await expect(page).not.toHaveURL(/range=/);
	await expect(page.getByText("Showing the last 30 days.")).toBeVisible();
});
