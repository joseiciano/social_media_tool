import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	addReadingFor,
	createProfileFor,
	expect,
	expectSignedInAs,
	moveChannelFor,
	test,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";
const DAY = 86_400_000;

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

async function publish(
	handle: string,
	reading: { views: number; likes: number; comments: number },
) {
	const id = await addPostFor(email, {
		handle,
		caption: `post ${handle}`,
		status: "published",
		scheduledAt: new Date(Date.now() - 2 * DAY),
	});
	await addReadingFor(id, reading, new Date(Date.now() - 3_600_000));
}

async function seed() {
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addChannelFor(email, {
		platform: "x",
		handle: "@xx",
		profile: "Cooking",
	});
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@buf",
		profile: "Cooking",
		via: "buffer",
	});
	await publish("@tt", { views: 1000, likes: 100, comments: 10 });
	await publish("@xx", { views: 40, likes: 4, comments: 1 });
}

const profileTable = (page: Page) =>
	page.getByRole("table", { name: /by profile/i });
const rowOf = (page: Page, name: string) =>
	profileTable(page).getByRole("row").filter({ hasText: name });

async function openInsights(page: Page, search = "") {
	await page.goto(`/insights${search}`);
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Insights", level: 1 }),
	).toBeVisible();
}

test("the By profile table sums each profile and sits above By channel", async ({
	page,
}) => {
	await seed();
	await openInsights(page);
	const headings = page.getByRole("heading", { level: 2 });
	const texts = await headings.allTextContents();
	expect(texts.indexOf("By profile")).toBeGreaterThan(-1);
	expect(texts.indexOf("By profile")).toBeLessThan(texts.indexOf("By channel"));

	const cells = (name: string) => rowOf(page, name).getByRole("cell");
	await expect(cells("My content")).toHaveText(["1", "1,000", "100", "10"]);
	await expect(cells("Cooking")).toHaveText(["2", "40", "4", "1"]);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("a profile with no reading shows dashes, and a moved account takes its numbers", async ({
	page,
}) => {
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await publish("@tt", { views: 50, likes: 5, comments: 2 });
	await openInsights(page);
	const cells = (name: string) => rowOf(page, name).getByRole("cell");
	await expect(cells("Cooking")).toHaveText([
		"0",
		"—No data",
		"—No data",
		"—No data",
	]);
	await expect(cells("My content")).toHaveText(["1", "50", "5", "2"]);

	await moveChannelFor(email, "@tt", "Cooking");
	await openInsights(page);
	await expect(cells("Cooking")).toHaveText(["1", "50", "5", "2"]);
	await expect(cells("My content")).toHaveText([
		"0",
		"—No data",
		"—No data",
		"—No data",
	]);
});

test("clicking a profile name selects it and keeps the range", async ({
	page,
}) => {
	await seed();
	await openInsights(page, "?range=7");
	await profileTable(page).getByRole("link", { name: "Cooking" }).click();
	await expect(page).toHaveURL(/profile=/);
	await expect(page).toHaveURL(/range=7/);
	await expect(profileTable(page)).toHaveCount(0);
	await expect(page.getByRole("table", { name: /by channel/i })).toContainText(
		"@xx",
	);
	await page.goBack();
	await expect(page).not.toHaveURL(/profile=/);
	await expect(profileTable(page)).toBeVisible();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("the table is absent with one profile", async ({ page }) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await publish("@tt", { views: 1, likes: 1, comments: 1 });
	await openInsights(page);
	await expect(page.getByRole("table", { name: /by channel/i })).toBeVisible();
	await expect(profileTable(page)).toHaveCount(0);
});

test("the page does not scroll sideways", async ({ page }) => {
	await seed();
	await openInsights(page);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
});
