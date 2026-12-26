import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	createProfileFor,
	expect,
	expectSignedInAs,
	moveChannelFor,
	openSidebar,
	publishPostFor,
	signOutFromMenu,
	test,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";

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

/** Noon of the local day `days` from today, so posts a day apart fall on different days in any zone. */
function noon(days: number): Date {
	const date = new Date();
	date.setHours(12, 0, 0, 0);
	date.setDate(date.getDate() + days);
	return date;
}

async function seed() {
	await createProfileFor(email, "Cooking");
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addChannelFor(email, {
		platform: "linkedin",
		handle: "@li",
		profile: "Cooking",
		reconnect: true,
	});
	const post = (
		handle: string,
		caption: string,
		status: "scheduled" | "failed" | "published",
		days: number,
		errorMessage?: string,
	) =>
		addPostFor(email, {
			handle,
			caption,
			status,
			scheduledAt: noon(days),
			errorMessage,
		});
	await post("@tt", "Pasta tomorrow", "scheduled", 1);
	await post("@li", "Soup in two days", "scheduled", 2);
	await post("@tt", "Burnt toast", "failed", -3, "TikTok refused the video.");
	await post("@tt", "Yesterday bake", "published", -1);
	await post("@tt", "Old news", "published", -20);
}

const rows = (page: Page) => page.locator("main li");
const tab = (page: Page, name: string) =>
	page.getByRole("button", { name: new RegExp(`^${name}`) });

async function openQueue(page: Page, search = "") {
	await page.goto(`/queue${search}`);
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { name: "Queue", level: 1 }),
	).toBeVisible();
}

test("the Queue groups posts by day, counts each tab and shows warnings", async ({
	page,
}) => {
	await seed();
	await openQueue(page);
	await expect(
		page.getByText("2 scheduled across 2 accounts in 2 profiles"),
	).toBeVisible();
	await expect(tab(page, "All")).toHaveText("All 4");
	await expect(tab(page, "Scheduled")).toHaveText("Scheduled 2");
	await expect(tab(page, "Failed")).toHaveText("Failed 1");
	await expect(tab(page, "Published")).toHaveText("Published 1");
	await expect(
		page.locator("main").getByRole("heading", { level: 2 }),
	).toHaveCount(4);
	await expect(
		page
			.locator("main")
			.getByRole("heading", { level: 2 })
			.filter({ hasText: "Today" }),
	).toHaveCount(0);
	await expect(rows(page)).toHaveCount(4);
	await expect(rows(page).first()).toContainText("Burnt toast");
	await expect(rows(page).first()).toContainText("TikTok refused the video.");
	await expect(page.getByText("TikTok refused the video.")).toHaveClass(
		/text-red/,
	);
	await expect(rows(page).first().locator("time")).toHaveAttribute(
		"datetime",
		/^\d{4}-\d\d-\d\dT/,
	);
	await expect(rows(page).first().locator("time")).not.toBeEmpty();
	const warning = page.getByText(/or this post fails\.$/);
	await expect(warning).toHaveText(
		"Reconnect LinkedIn (@li) or this post fails.",
	);
	await expect(warning).toHaveClass(/text-amber/);
	await expect(warning.getByRole("link")).toHaveAttribute(
		"href",
		/^\/channels\?.*selected=/,
	);
	await expect(
		rows(page).filter({ hasText: "Soup in two days" }),
	).toContainText("Cooking");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("the status tabs filter by keyboard and the filter survives a reload", async ({
	page,
}) => {
	await seed();
	await openQueue(page);
	await tab(page, "Failed").focus();
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/status=failed/);
	await expect(tab(page, "Failed")).toHaveAttribute("aria-pressed", "true");
	await expect(tab(page, "All")).toHaveAttribute("aria-pressed", "false");
	await expect(rows(page)).toHaveCount(1);
	await expect(tab(page, "All")).toHaveText("All 4");
	await page.reload();
	await expect(tab(page, "Failed")).toHaveAttribute("aria-pressed", "true");
	await expect(rows(page)).toHaveCount(1);
	await tab(page, "Published").click();
	await expect(rows(page)).toHaveCount(1);
	await expect(rows(page).first()).toContainText("Yesterday bake");
	await openQueue(page, "?status=nonsense");
	await expect(tab(page, "All")).toHaveAttribute("aria-pressed", "true");
	await expect(rows(page)).toHaveCount(4);
});

test("a row opens with the Enter key and sets the post in the address", async ({
	page,
}) => {
	await seed();
	await openQueue(page);
	await page.getByRole("link", { name: "Pasta tomorrow" }).focus();
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/post=[0-9a-f-]{36}/);
});

test("No posts match this filter; the profile filter and a moved account change the list", async ({
	page,
}) => {
	await seed();
	await openQueue(page);
	await openSidebar(page);
	await page
		.getByRole("list", { name: "Show profile" })
		.getByRole("link", { name: /Cooking/ })
		.click();
	await expect(page).toHaveURL(/profile=/);
	await expect(
		page.getByText("1 scheduled across 1 account in Cooking"),
	).toBeVisible();
	await expect(rows(page)).toHaveCount(1);
	await expect(rows(page).first()).toContainText("Soup in two days");
	await expect(rows(page).first()).not.toContainText("Cooking");
	await tab(page, "Failed").click();
	await expect(page.getByText("No posts match this filter.")).toBeVisible();

	await moveChannelFor(email, "@tt", "Cooking");
	await page.reload();
	await page.waitForLoadState("networkidle");
	await tab(page, "All").click();
	await expect(rows(page)).toHaveCount(4);
});

test("Show older posts loads published posts past 14 days", async ({
	page,
}) => {
	await seed();
	await openQueue(page);
	await expect(page.getByText("Old news")).toHaveCount(0);
	await page.getByRole("button", { name: "Show older posts" }).click();
	await expect(page).toHaveURL(/since=28/);
	await expect(page.getByText("Old news")).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Show older posts" }),
	).toHaveCount(0);
	await expect(tab(page, "Published")).toHaveText("Published 2");
});

test("a due post turns Published on the page without a reload; a stopped publish shows Failed", async ({
	page,
}) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	const soon = await addPostFor(email, {
		handle: "@tt",
		caption: "Going out now",
		status: "scheduled",
		scheduledAt: new Date(Date.now() + 20_000),
	});
	await addPostFor(email, {
		handle: "@tt",
		caption: "Lost job",
		status: "publishing",
		scheduledAt: new Date(Date.now() - 5 * 60_000),
	});
	await openQueue(page);
	const going = rows(page).filter({ hasText: "Going out now" });
	await expect(going).toContainText("Scheduled");
	const lost = rows(page).filter({ hasText: "Lost job" });
	await expect(lost).toContainText("Failed");
	await expect(lost).toContainText("Publishing stopped");
	await publishPostFor(soon);
	await expect(going).toContainText("Published", { timeout: 20_000 });
	await expect(
		page.getByRole("status").or(page.locator('[aria-live="polite"]')),
	).toContainText("post is now published.");
});

test("another user's posts never show", async ({ page }) => {
	await seed();
	await openQueue(page);
	await expect(rows(page)).toHaveCount(4);
	await signOutFromMenu(page);
	await expect(page).toHaveURL(/sign-in/);
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	const other = `e2e-${crypto.randomUUID()}@example.test`;
	await page.getByLabel("Email").fill(other);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await openQueue(page);
	await expect(page.getByText("Nothing scheduled")).toBeVisible();
	await expect(page.getByText("Pasta tomorrow")).toHaveCount(0);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("a post with no caption has a named link and no axe violations", async ({
	page,
}) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addPostFor(email, {
		handle: "@tt",
		caption: "",
		status: "scheduled",
		scheduledAt: noon(1),
	});
	await openQueue(page);
	await expect(
		page.getByRole("link", { name: "Post with no caption (clip.mp4)" }),
	).toBeVisible();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});
