import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelAudienceFor,
	addChannelFor,
	addChannelSampleFor,
	addPostFor,
	addPostSampleFor,
	createProfileFor,
	expect,
	expectSignedInAs,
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

async function expectNoHorizontalScroll(page: Page) {
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
}

/** Every part of the page at once: tiles, chart, both tables with every kind of row, the YouTube section and two profiles. */
async function seedFullPage() {
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addChannelFor(email, { platform: "youtube", handle: "@yt" });
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@buf",
		via: "buffer",
	});
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@paused",
		reconnect: true,
		profile: "Cooking",
	});
	await addChannelFor(email, { platform: "linkedin", handle: "@li" });
	for (let i = 0; i < 4; i++) {
		await addChannelSampleFor(email, "@tt", {
			followers: 500 + i * 10,
			capturedAt: ago((3 - i) * DAY),
		});
	}
	await addChannelAudienceFor(email, "@yt", {
		capturedAt: ago(DAY),
		audience: [
			{ ageGroup: "18-24", gender: "female", percent: 30 },
			{ ageGroup: "25-34", gender: "male", percent: 70 },
		],
	});
	const clip = ago(3 * DAY);
	const tt = await addPostFor(email, {
		handle: "@tt",
		caption: "Full page clip",
		status: "published",
		scheduledAt: clip,
	});
	const yt = await addPostFor(email, {
		handle: "@yt",
		caption: "Full page watch",
		status: "published",
		scheduledAt: clip,
	});
	await addPostFor(email, {
		handle: "@buf",
		caption: "Full page buffer",
		status: "published",
		scheduledAt: clip,
	});
	await addPostSampleFor(tt, {
		key: "1h",
		state: "done",
		dueAt: clip,
		capturedAt: ago(2 * DAY),
		views: 1200,
		likes: 80,
		comments: 9,
		shares: 4,
	});
	await addPostSampleFor(tt, {
		key: "24h",
		state: "skipped",
		reason: "unavailable",
		dueAt: ago(2 * DAY),
	});
	await addPostSampleFor(tt, {
		key: "7d",
		state: "pending",
		dueAt: new Date(Date.now() + 4 * DAY),
	});
	await addPostSampleFor(yt, {
		key: "1h",
		state: "done",
		dueAt: clip,
		capturedAt: ago(2 * DAY),
		views: 500,
		likes: 40,
		comments: 3,
		watchMinutes: 300,
		averageViewSeconds: 90,
		averageViewPercent: 45,
	});
}

test("the full Insights page and both history dialogs pass axe in both themes with no sideways scroll", async ({
	page,
}) => {
	await seedFullPage();
	await page.goto("/insights?profile=all&range=30");
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Insights", level: 1 }),
	).toBeVisible();
	await expect(page.getByRole("table", { name: "By profile" })).toBeVisible();
	await expect(page.getByRole("table", { name: "By channel" })).toBeVisible();
	await expect(page.getByRole("table", { name: "By post" })).toBeVisible();
	await expect(
		page.getByText("Cannot view metrics while using Buffer").first(),
	).toBeVisible();
	await expect(
		page.getByText("Paused: reconnect needed").first(),
	).toBeVisible();
	await expectNoHorizontalScroll(page);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await page.getByRole("button", { name: /Full page clip/ }).click();
	const post = page.getByRole("dialog", { name: "Post history" });
	await expect(post).toBeVisible();
	await expect(post).toContainText("Not read");
	await expectNoHorizontalScroll(page);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Escape");
	await expect(post).toBeHidden();

	await page.getByRole("button", { name: /TikTok @tt/ }).click();
	const account = page.getByRole("dialog", { name: "Followers by day" });
	await expect(account).toBeVisible();
	await expectNoHorizontalScroll(page);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Escape");
	await expect(account).toBeHidden();
});
