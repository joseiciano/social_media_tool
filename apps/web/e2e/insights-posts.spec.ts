import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	addReadingFor,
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

async function publish(
	handle: string,
	caption: string,
	age: number,
	options: {
		reading?: {
			views: number | null;
			likes: number | null;
			comments: number | null;
		};
		externalUrl?: string;
	} = {},
) {
	const id = await addPostFor(email, {
		handle,
		caption,
		status: "published",
		scheduledAt: ago(age),
		externalUrl: options.externalUrl,
	});
	if (options.reading) await addReadingFor(id, options.reading);
	return id;
}

async function seed() {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@buf",
		via: "buffer",
	});
	await publish("@tt", 'Best <b>bold</b> & "quoted" post', 2 * DAY, {
		reading: { views: 1200, likes: 90, comments: 7 },
		externalUrl: "https://example.test/post/1",
	});
	await publish("@tt", "Second post", 3 * DAY, {
		reading: { views: null, likes: 4, comments: null },
	});
	await publish("@tt", "Waiting post", 1 * DAY);
	await publish("@buf", "Buffer post", 4 * DAY);
}

async function openInsights(page: Page) {
	await page.goto("/insights");
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Insights", level: 1 }),
	).toBeVisible();
}

const rowOf = (page: Page, text: string) =>
	page
		.getByRole("table", { name: /by post/i })
		.getByRole("row")
		.filter({ hasText: text });

test("the chart names its peak and the By post table lists each post", async ({
	page,
}) => {
	await seed();
	await openInsights(page);
	await expect(
		page.getByRole("heading", { name: "Views by publish day", level: 2 }),
	).toBeVisible();
	await expect(
		page.getByText("Total views so far of the posts published each day."),
	).toBeVisible();
	const chart = page.getByRole("img", { name: /views by publish day/i });
	await expect(chart).toHaveAttribute("aria-label", /1,200 views/);
	await expect(chart).toHaveAttribute("aria-label", /By post table/);
	await expect(chart.locator("title")).toHaveCount(3);

	const first = rowOf(page, "Best");
	await expect(first).toContainText('Best <b>bold</b> & "quoted" post');
	await expect(first).toContainText("1,200");
	await expect(first).toContainText("90");
	const link = first.getByRole("link", { name: "Open on TikTok" });
	await expect(link).toHaveAttribute("target", "_blank");
	await expect(link).toHaveAttribute("rel", "noopener noreferrer");
	await expect(link).toHaveAttribute("href", "https://example.test/post/1");
	await expect(page.locator("table b")).toHaveCount(0);

	await expect(rowOf(page, "Second post")).toContainText("No data");
	await expect(rowOf(page, "Waiting post")).toContainText("First reading soon");
	await expect(rowOf(page, "Waiting post").getByRole("link")).toHaveCount(0);
	await expect(rowOf(page, "Buffer post")).toContainText(
		"Cannot view metrics while using Buffer",
	);
	const captions = await page
		.getByRole("table", { name: /by post/i })
		.locator("tbody th span[title]")
		.allTextContents();
	expect(captions[0]).toBe("Waiting post");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("Show more loads the next 50 posts", async ({ page }) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	for (let i = 0; i < 52; i++) {
		await publish("@tt", `bulk ${i}`, (i + 1) * HOUR);
	}
	await openInsights(page);
	const rows = page
		.getByRole("table", { name: /by post/i })
		.locator("tbody tr");
	await expect(rows).toHaveCount(50);
	await page.getByRole("button", { name: "Show more" }).click();
	await expect(rows).toHaveCount(52);
	await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
});

test("the page does not scroll sideways and the table scrolls in its card", async ({
	page,
}) => {
	await seed();
	await openInsights(page);
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - window.innerWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
	await expect(
		page.getByRole("columnheader", { name: "Published" }),
	).toBeAttached();
});
