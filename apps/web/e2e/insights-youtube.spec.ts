import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelAudienceFor,
	addChannelFor,
	addPostFor,
	addPostSampleFor,
	expect,
	expectSignedInAs,
	test,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SHOTS = process.env.INSIGHTS_SHOTS_DIR;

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

async function openInsights(page: Page) {
	await page.goto("/insights");
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Insights", level: 1 }),
	).toBeVisible();
}

async function shot(page: Page, name: string, project: string) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await page.screenshot({ path: `${SHOTS}/${name}-${project}.png` });
}

async function watchedPost(
	handle: string,
	age: number,
	figures: {
		views: number | null;
		watchMinutes: number | null;
		averageViewSeconds: number | null;
		averageViewPercent: number | null;
	},
) {
	const publishedAt = ago(age * DAY);
	const postId = await addPostFor(email, {
		handle,
		caption: `Video ${handle} ${age}`,
		status: "published",
		scheduledAt: publishedAt,
	});
	await addPostSampleFor(postId, {
		key: "1h",
		state: "done",
		dueAt: publishedAt,
		capturedAt: ago(DAY),
		...figures,
	});
}

test("the YouTube section shows the weighted figures and one audience table for each channel", async ({
	page,
}, testInfo) => {
	await addChannelFor(email, { platform: "youtube", handle: "@yt-one" });
	await addChannelFor(email, { platform: "youtube", handle: "@yt-two" });
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await watchedPost("@yt-one", 2, {
		views: 100,
		watchMinutes: 90,
		averageViewSeconds: 100,
		averageViewPercent: 50,
	});
	await watchedPost("@yt-one", 3, {
		views: 300,
		watchMinutes: 150,
		averageViewSeconds: 200,
		averageViewPercent: 10,
	});
	await watchedPost("@yt-one", 4, {
		views: 900,
		watchMinutes: null,
		averageViewSeconds: null,
		averageViewPercent: null,
	});
	await addChannelAudienceFor(email, "@yt-one", {
		capturedAt: ago(2 * DAY),
		audience: [
			{ ageGroup: "age18-24", gender: "female", percent: 20 },
			{ ageGroup: "age18-24", gender: "male", percent: 30.5 },
			{ ageGroup: "age65-", gender: "user_specified", percent: 1 },
		],
	});
	await addChannelAudienceFor(email, "@yt-two", {
		capturedAt: ago(DAY),
		audience: [],
	});
	await openInsights(page);
	const section = page.getByRole("region", { name: "YouTube", exact: true });
	await expect(section).toBeVisible();
	await expect(section.getByText("Watch time", { exact: true })).toBeVisible();
	await expect(section.locator("dd").nth(0)).toHaveText("4 h 0 min");
	await expect(section.locator("dd").nth(1)).toHaveText("2:55");
	await expect(section.locator("dd").nth(2)).toHaveText("20%");
	const first = section.getByRole("table", { name: /@yt-one/ });
	await expect(first).toBeVisible();
	await expect(
		first.getByRole("columnheader", { name: "User specified" }),
	).toBeVisible();
	const rows = first.locator("tbody tr");
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0)).toContainText("18-24");
	await expect(rows.nth(0)).toContainText("20%");
	await expect(rows.nth(0)).toContainText("30.5%");
	await expect(rows.nth(1)).toContainText("65+");
	await expect(section.getByRole("table")).toHaveCount(1);
	await expect(
		section.getByText(
			"YouTube hides audience figures below its privacy thresholds.",
		),
	).toBeVisible();
	await expect(
		section.getByRole("heading", { level: 3 }).first(),
	).toContainText("Audience, last 28 days (as of");
	const bars = await first.locator("[data-audience-bar]").evaluateAll((els) =>
		els.map((el) => {
			const bar = el.getBoundingClientRect();
			const cell = el.closest("td")?.getBoundingClientRect();
			return {
				width: bar.width,
				inside:
					cell !== undefined &&
					bar.left >= cell.left - 0.5 &&
					bar.right <= cell.right + 0.5 &&
					bar.top >= cell.top - 0.5 &&
					bar.bottom <= cell.bottom + 0.5,
			};
		}),
	);
	expect(bars).toHaveLength(3);
	for (const bar of bars) {
		expect(bar.inside).toBe(true);
		expect(bar.width).toBeGreaterThan(0);
	}
	await section.scrollIntoViewIfNeeded();
	await shot(page, "youtube", testInfo.project.name);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	if (testInfo.project.name === "mobile-390") {
		const scroller = first.locator("xpath=ancestor::section[1]");
		const fits = await scroller.evaluate(
			(el) => el.scrollWidth > el.clientWidth,
		);
		expect(fits).toBe(true);
		const page_ = await page.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth,
		);
		expect(page_).toBe(true);
	}
});

test("no YouTube section without a YouTube channel that has a value", async ({
	page,
}) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addChannelFor(email, { platform: "youtube", handle: "@yt-new" });
	await watchedPost("@yt-new", 2, {
		views: 10,
		watchMinutes: null,
		averageViewSeconds: null,
		averageViewPercent: null,
	});
	await openInsights(page);
	await expect(page.getByRole("heading", { name: "By channel" })).toBeVisible();
	await expect(
		page.getByRole("region", { name: "YouTube", exact: true }),
	).toHaveCount(0);
});
