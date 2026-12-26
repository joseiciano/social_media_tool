import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addChannelSampleFor,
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
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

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

const ago = (ms: number) => new Date(Date.now() - ms);

async function publish(
	handle: string,
	reading: { views: number; likes: number; comments: number },
	capturedAt: Date,
) {
	const id = await addPostFor(email, {
		handle,
		caption: `post ${handle}`,
		status: "published",
		scheduledAt: ago(2 * DAY),
	});
	await addReadingFor(id, reading, capturedAt);
}

async function seed() {
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addChannelFor(email, {
		platform: "x",
		handle: "@xx",
		profile: "Cooking",
		reconnect: true,
	});
	await addChannelFor(email, { platform: "linkedin", handle: "@li" });
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@buf",
		via: "buffer",
	});
	await addChannelFor(email, { platform: "tiktok", handle: "@new" });
	await publish(
		"@tt",
		{ views: 1000, likes: 100, comments: 10 },
		ago(2 * HOUR),
	);
	await publish("@xx", { views: 40, likes: 4, comments: 1 }, ago(3 * DAY));
	await addChannelSampleFor(email, "@tt", {
		followers: 1000,
		capturedAt: ago(20 * DAY),
	});
	await addChannelSampleFor(email, "@tt", {
		followers: 1055,
		capturedAt: ago(2 * HOUR),
	});
	await addChannelSampleFor(email, "@xx", {
		followers: 12,
		capturedAt: ago(3 * DAY),
	});
}

const rowOf = (page: Page, handle: string) =>
	page
		.getByRole("table", { name: /by channel/i })
		.getByRole("row")
		.filter({ hasText: handle });

async function openInsights(page: Page, search = "") {
	await page.goto(`/insights${search}`);
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Insights", level: 1 }),
	).toBeVisible();
}

test("the By channel table shows numbers, followers and each special sentence", async ({
	page,
}) => {
	await seed();
	await openInsights(page);
	await expect(
		page.getByRole("heading", { name: "By channel", level: 2 }),
	).toBeVisible();

	const direct = rowOf(page, "@tt");
	await expect(direct).toContainText("TikTok");
	await expect(direct).toContainText("1,000");
	await expect(direct).toContainText("100");
	await expect(direct).toContainText("1,055");
	await expect(direct).toContainText("+55 in 30 days");
	await expect(direct).toContainText("2 hours ago");
	await expect(direct).toContainText("My content");

	const paused = rowOf(page, "@xx");
	await expect(paused).toContainText("Cooking");
	await expect(paused).toContainText("40");
	await expect(paused).toContainText("12");
	await expect(paused).toContainText("Not enough history yet");
	await expect(paused).toContainText("Paused: reconnect needed");

	await expect(rowOf(page, "@li")).toContainText(
		"LinkedIn metrics are not available yet.",
	);
	await expect(rowOf(page, "@buf")).toContainText(
		"Cannot view metrics while using Buffer",
	);
	await expect(rowOf(page, "@new")).toContainText(
		"First sync runs within 1 hour.",
	);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("a profile hides the Profile column and keeps only its channels", async ({
	page,
}) => {
	await seed();
	await openInsights(page);
	await openSidebar(page);
	await page
		.getByRole("link", { name: /^Cooking/ })
		.first()
		.click();
	await expect(page).toHaveURL(/profile=/);
	await expect(rowOf(page, "@xx")).toBeVisible();
	await expect(rowOf(page, "@tt")).toHaveCount(0);
	await expect(page.getByRole("columnheader", { name: "Profile" })).toHaveCount(
		0,
	);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("the table scrolls inside its card and the page does not scroll sideways", async ({
	page,
}) => {
	await seed();
	await openInsights(page);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	await expect(
		page.getByRole("columnheader", { name: "Channel", exact: true }),
	).toBeVisible();
});

test("the Channels card says when the account was synced", async ({ page }) => {
	await seed();
	await page.goto("/channels");
	await page.waitForLoadState("networkidle");
	const cardOf = (handle: string) =>
		page
			.getByRole("listitem")
			.filter({ hasText: "queued" })
			.filter({ hasText: handle });
	await expect(cardOf("@tt")).toContainText("Synced 2 hours ago");
	await expect(cardOf("@xx")).toContainText("Synced 3 days ago");
	await expect(cardOf("@new")).toContainText("Not synced yet");
	await expect(cardOf("@buf")).not.toContainText("Synced");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});
