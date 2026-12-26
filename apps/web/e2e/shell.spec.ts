import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, openSidebar, test } from "./fixtures";

const AREAS = [
	{
		path: "/channels",
		name: "Channels",
		title: "No channels yet",
		description:
			"Connect your LinkedIn, X, TikTok, Bluesky and YouTube accounts and group them into profiles. Then you can post to all of them from one place.",
	},
	{
		path: "/queue",
		name: "Queue",
		title: "Nothing scheduled",
		description:
			"Your scheduled and published posts show here. Connect a channel and upload a video to schedule your first post.",
	},
	{
		path: "/media",
		name: "Media",
		title: "No videos yet",
		description:
			"Upload videos here. Each video is checked against the limits of each platform before you schedule it.",
	},
	{
		path: "/insights",
		name: "Insights",
		title: "No insights yet",
		description:
			"Views, likes and comments for your posts show here after they are published.",
	},
] as const;

const THEMES: Theme[] = ["light", "dark"];

test.beforeEach(async ({ page }) => {
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill("correct horse battery");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	test.info().annotations.push({ type: "email", description: email });
});

function emailOf(info: ReturnType<typeof test.info>): string {
	return info.annotations.find((a) => a.type === "email")?.description ?? "";
}

test("layout follows the width: sidebar from 768px, top bar with menu button below", async ({
	page,
}) => {
	const wide = (page.viewportSize()?.width ?? 0) >= 768;
	const sidebar = page.locator("#sidebar");
	if (wide) {
		await expect(sidebar).toBeVisible();
		expect((await sidebar.boundingBox())?.width).toBe(240);
		await expect(
			page.getByRole("button", { name: "Menu", exact: true }),
		).toBeHidden();
		await expect(page.locator('[data-slot="primary-action"]')).toBeHidden();
		await expect(page.locator('[data-slot="profiles"]')).toBeVisible();
	} else {
		await expect(sidebar).toBeHidden();
		await expect(page.getByRole("banner")).toBeVisible();
		await page.getByRole("button", { name: "Menu", exact: true }).click();
		await expect(sidebar).toBeVisible();
	}
	await expect(page.getByRole("main")).toBeVisible();
});

for (const area of AREAS) {
	test(`${area.name}: empty state, current page marker and no serious axe violations`, async ({
		page,
	}) => {
		await openSidebar(page);
		await page
			.getByRole("navigation", { name: "Main" })
			.getByRole("link", { name: area.name })
			.click();
		await expect(page).toHaveURL(area.path);
		await expect(
			page.getByRole("heading", { level: 1, name: area.name }),
		).toBeVisible();
		await expect(
			page.getByRole("heading", { level: 2, name: area.title }),
		).toBeVisible();
		await expect(
			page.getByText(area.description, { exact: true }),
		).toBeVisible();

		await openSidebar(page);
		const nav = page.getByRole("navigation", { name: "Main" });
		await expect(nav.locator('[aria-current="page"]')).toHaveText(area.name);
		await expect(nav.getByRole("link")).toHaveCount(4);

		for (const theme of THEMES) {
			await expectNoSeriousAxeViolations(page, theme);
		}
	});
}

test("account menu: opens upward with email, Settings and Sign out; closes on Escape and outside click", async ({
	page,
}, info) => {
	const email = emailOf(info);
	await openSidebar(page);
	const button = page.getByRole("button", { name: /Account menu/ });
	await expect(button).toContainText(email);
	await expect(button).toHaveAttribute("aria-expanded", "false");
	await expect(button).not.toHaveAttribute("aria-controls");

	await button.click();
	const menu = page.getByRole("menu", { name: "Account" });
	await expect(menu).toBeVisible();
	await expect(button).toHaveAttribute("aria-expanded", "true");
	await expect(button).toHaveAttribute("aria-controls", "account-menu");
	await expect(menu.getByRole("menuitem")).toHaveText(["Settings", "Sign out"]);
	await expect(
		page.locator("#sidebar").getByText(email, { exact: true }),
	).toBeVisible();
	const buttonBox = await button.boundingBox();
	const menuBox = await menu.boundingBox();
	expect((menuBox?.y ?? 0) + (menuBox?.height ?? 0)).toBeLessThanOrEqual(
		buttonBox?.y ?? 0,
	);
	for (const theme of THEMES) {
		await expectNoSeriousAxeViolations(page, theme);
	}

	await page.keyboard.press("Escape");
	await expect(menu).toBeHidden();
	await expect(button).toBeFocused();

	await button.click();
	await expect(menu).toBeVisible();
	await page.getByRole("main").click({ position: { x: 5, y: 5 } });
	await expect(menu).toBeHidden();
});

test("account menu works with the keyboard only", async ({ page }) => {
	await openSidebar(page);
	const button = page.getByRole("button", { name: /Account menu/ });
	await button.focus();
	await page.keyboard.press("Enter");
	const settings = page.getByRole("menuitem", { name: "Settings" });
	const signOut = page.getByRole("menuitem", { name: "Sign out" });
	await expect(settings).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(signOut).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(settings).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL("/settings");
	await expect(page.getByRole("menu")).toHaveCount(0);
	await expect(
		page.getByRole("heading", { level: 1, name: "Settings" }),
	).toBeVisible();
});

test("keyboard: Tab reaches the navigation links in order", async ({
	page,
}) => {
	await openSidebar(page);
	const nav = page.getByRole("navigation", { name: "Main" });
	await nav.getByRole("link", { name: "Channels" }).focus();
	for (const name of ["Queue", "Media", "Insights"]) {
		await page.keyboard.press("Tab");
		await expect(nav.getByRole("link", { name })).toBeFocused();
	}
	const profiles = page.getByRole("list", { name: "Show profile" });
	for (const name of ["All profiles", /My content/]) {
		await page.keyboard.press("Tab");
		await expect(profiles.getByRole("link", { name })).toBeFocused();
	}
	await page.keyboard.press("Tab");
	await expect(
		page.getByRole("button", { name: /Account menu/ }),
	).toBeFocused();
});

test("phone menu closes with Escape", async ({ page }) => {
	const menu = page.getByRole("button", { name: "Menu", exact: true });
	test.skip(!(await menu.isVisible()), "phone layout only");
	await menu.click();
	await expect(page.locator("#sidebar")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.locator("#sidebar")).toBeHidden();
	await expect(menu).toBeFocused();
});

test("skip link is the first Tab stop and moves focus to the page", async ({
	page,
}) => {
	await page.locator("body").press("Tab");
	const skip = page.getByRole("link", { name: "Skip to content" });
	await expect(skip).toBeFocused();
	await expect(skip).toBeVisible();
	await page.keyboard.press("Enter");
	await expect(page.locator("main#content")).toBeFocused();
});

test("phone: choosing a link in the open panel closes it and focuses the page", async ({
	page,
}) => {
	const menu = page.getByRole("button", { name: "Menu", exact: true });
	test.skip(!(await menu.isVisible()), "phone layout only");
	await menu.click();
	await page
		.getByRole("navigation", { name: "Main" })
		.getByRole("link", { name: "Media" })
		.click();
	await expect(page).toHaveURL("/media");
	await expect(page.locator("#sidebar")).toBeHidden();
	await expect(page.locator("main#content")).toBeFocused();
});

test("a signed-out session is caught when navigating inside the shell", async ({
	page,
	context,
}) => {
	await openSidebar(page);
	await context.clearCookies();
	await page
		.getByRole("navigation", { name: "Main" })
		.getByRole("link", { name: "Queue" })
		.click();
	await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fqueue/);
});

test("sign-out failure shows a message and keeps the menu usable", async ({
	page,
}) => {
	await openSidebar(page);
	await page.route("**/api/auth/sign-out", (route) =>
		route.fulfill({ status: 500, json: { message: "boom" } }),
	);
	await page.getByRole("button", { name: /Account menu/ }).click();
	await page.getByRole("menuitem", { name: "Sign out" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"Could not sign out. Try again.",
	);
	await expect(page.getByRole("menu", { name: "Account" })).toBeVisible();
	await expect(page).toHaveURL("/channels");
});
