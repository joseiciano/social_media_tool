import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addChannelSampleFor,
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

async function signUp(page: Page): Promise<string> {
	const address = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(address);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, address);
	return address;
}

test.beforeEach(async ({ page }) => {
	email = await signUp(page);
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

async function seedPost(handle = "@tt") {
	await addChannelFor(email, { platform: "tiktok", handle });
	const publishedAt = ago(10 * DAY);
	const postId = await addPostFor(email, {
		handle,
		caption: "Launch <b>day</b> clip",
		status: "published",
		scheduledAt: publishedAt,
	});
	const due = (hours: number) => new Date(publishedAt.getTime() + hours * HOUR);
	return { postId, due };
}

test("the post dialog shows each reading and the reason a reading is missing", async ({
	page,
}, testInfo) => {
	const { postId, due } = await seedPost();
	await addPostSampleFor(postId, {
		key: "1h",
		state: "done",
		dueAt: due(1),
		capturedAt: due(1),
		views: 120,
		likes: 9,
		comments: 3,
		shares: 1,
	});
	await addPostSampleFor(postId, {
		key: "24h",
		state: "blocked",
		reason: "reconnect_needed",
		dueAt: due(24),
	});
	await addPostSampleFor(postId, {
		key: "7d",
		state: "skipped",
		reason: "long_wait",
		dueAt: due(168),
	});
	await addPostSampleFor(postId, {
		key: "30d",
		state: "pending",
		dueAt: new Date(Date.now() + 2 * DAY),
	});
	await openInsights(page);
	const opener = page.getByRole("button", { name: /Launch <b>day<\/b> clip/ });
	await opener.click();
	const dialog = page.getByRole("dialog", { name: "Post history" });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
	await expect(dialog).toContainText("Launch <b>day</b> clip");
	const table = dialog.getByRole("table", {
		name: "Readings after publishing",
	});
	const rows = table.locator("tbody tr");
	await expect(rows).toHaveCount(4);
	await expect(rows.nth(0)).toContainText("1 hour after publishing");
	await expect(rows.nth(0)).toContainText("120");
	await expect(rows.nth(0).locator("time")).toHaveAttribute("datetime", /.+/);
	await expect(rows.nth(1)).toContainText("1 day after publishing");
	await expect(rows.nth(1)).toContainText(
		"Waiting for you to reconnect TikTok.",
	);
	await expect(rows.nth(2)).toContainText("7 days after publishing");
	await expect(rows.nth(2)).toContainText(
		"Not read: TikTok asked the tool to wait too long.",
	);
	await expect(rows.nth(3)).toContainText("30 days after publishing");
	await expect(rows.nth(3)).toContainText(/Due \w{3}, \w{3} \d+/);
	await expect(
		table.getByRole("columnheader", { name: "Watch minutes" }),
	).toHaveCount(0);
	await shot(page, "post-history", testInfo.project.name);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await expect(opener).toBeFocused();
});

test("every other reason shows its sentence and watch figures add columns", async ({
	page,
}) => {
	const { postId, due } = await seedPost();
	await addPostSampleFor(postId, {
		key: "1h",
		state: "skipped",
		reason: "rejected",
		dueAt: due(1),
	});
	await addPostSampleFor(postId, {
		key: "24h",
		state: "skipped",
		reason: "unavailable",
		dueAt: due(24),
	});
	await addPostSampleFor(postId, {
		key: "7d",
		state: "skipped",
		reason: "too_late",
		dueAt: due(168),
	});
	await addPostSampleFor(postId, {
		key: "30d",
		state: "done",
		reason: "no_data",
		dueAt: due(720),
		capturedAt: due(721),
	});
	await openInsights(page);
	await page.getByRole("button", { name: /Launch/ }).click();
	const dialog = page.getByRole("dialog", { name: "Post history" });
	const rows = dialog.locator("tbody tr");
	await expect(rows.nth(0)).toContainText(
		"Not read: TikTok refused the request.",
	);
	await expect(rows.nth(1)).toContainText("Not read: TikTok did not answer.");
	await expect(rows.nth(2)).toContainText(
		"Not read: the account was not syncing at that time.",
	);
	await expect(rows.nth(3)).toContainText(
		"TikTok gave no numbers for this post yet.",
	);
	await page.keyboard.press("Escape");

	await addPostSampleFor(await seedExtraWatchPost(), {
		key: "1h",
		state: "done",
		dueAt: new Date(),
		capturedAt: new Date(),
		views: 50,
		watchMinutes: 12.5,
		averageViewSeconds: 30,
		averageViewPercent: 61.2,
	});
	await page.reload();
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: /Watch clip/ }).click();
	const watch = page.getByRole("dialog", { name: "Post history" });
	await expect(
		watch.getByRole("columnheader", { name: "Watch minutes" }),
	).toBeVisible();
	await expect(
		watch.getByRole("columnheader", { name: "Average view (seconds)" }),
	).toBeVisible();
	await expect(
		watch.getByRole("columnheader", { name: "Average viewed (%)" }),
	).toBeVisible();
	await expect(watch.locator("tbody tr").first()).toContainText("12.5");
	await expect(watch.locator("tbody tr").first()).toContainText("61.2");
});

async function seedExtraWatchPost(): Promise<string> {
	return addPostFor(email, {
		handle: "@tt",
		caption: "Watch clip",
		status: "published",
		scheduledAt: ago(2 * HOUR),
	});
}

test("the account dialog shows the followers line and a table of days", async ({
	page,
}, testInfo) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	for (let i = 0; i < 5; i++) {
		await addChannelSampleFor(email, "@tt", {
			followers: 1000 + i * 25,
			capturedAt: ago((4 - i) * DAY),
		});
	}
	await addChannelSampleFor(email, "@tt", {
		followers: 1,
		capturedAt: ago(120 * DAY),
	});
	await openInsights(page);
	const opener = page.getByRole("button", { name: /TikTok @tt/ });
	await opener.focus();
	await page.keyboard.press("Enter");
	const dialog = page.getByRole("dialog", { name: "Followers by day" });
	await expect(dialog).toBeVisible();
	const chart = dialog.getByRole("img", { name: /followers by day/i });
	await expect(chart).toHaveAttribute(
		"aria-label",
		/From 1,000 on .* to 1,100 on /,
	);
	await expect(chart.locator("title")).toHaveCount(5);
	const rows = dialog
		.getByRole("table", { name: "Followers by day" })
		.locator("tbody tr");
	await expect(rows).toHaveCount(5);
	await expect(rows.first()).toContainText("1,100");
	await expect(rows.last()).toContainText("1,000");
	const box = await dialog.boundingBox();
	const viewport = page.viewportSize();
	if (viewport && viewport.width < 640) {
		expect(box?.width).toBe(viewport.width);
		expect(box?.height).toBe(viewport.height);
	}
	await shot(page, "account-history", testInfo.project.name);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Tab");
	await page.keyboard.press("Tab");
	await expect(dialog.locator(":focus")).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await expect(opener).toBeFocused();
});

test("a Buffer account and a Buffer post have no history to open", async ({
	page,
}) => {
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@buf",
		via: "buffer",
	});
	await addPostFor(email, {
		handle: "@buf",
		caption: "Buffer post",
		status: "published",
		scheduledAt: ago(DAY),
	});
	await openInsights(page);
	await expect(page.getByRole("button", { name: /Buffer post/ })).toHaveCount(
		0,
	);
	await expect(page.getByRole("button", { name: /TikTok @buf/ })).toHaveCount(
		0,
	);
});

test("a post id of another workspace gives the not found message", async ({
	page,
	browser,
}) => {
	const { postId: mine } = await seedPost();
	const otherContext = await browser.newContext();
	const otherPage = await otherContext.newPage();
	const otherEmail = await signUp(otherPage);
	await addChannelFor(otherEmail, { platform: "tiktok", handle: "@other" });
	const theirs = await addPostFor(otherEmail, {
		handle: "@other",
		caption: "Their post",
		status: "published",
		scheduledAt: ago(DAY),
	});
	await otherContext.close();
	await openInsights(page);
	let status = 0;
	await page.route("**/_serverFn/**", async (route) => {
		const url = route.request().url();
		await route.continue(
			url.includes(mine) ? { url: url.replace(mine, theirs) } : {},
		);
	});
	page.on("response", (response) => {
		if (response.url().includes(theirs)) status = response.status();
	});
	await page.getByRole("button", { name: /Launch/ }).click();
	const dialog = page.getByRole("dialog", { name: "Post history" });
	await expect(dialog.getByRole("alert")).toContainText(
		"This history could not be loaded.",
	);
	expect(status).toBe(404);
	await expect(dialog).not.toContainText("Their post");
});
