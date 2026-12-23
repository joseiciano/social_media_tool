import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations } from "./axe";
import { expect, expectSignedInAs, test } from "./fixtures";

const PASSWORD = "correct horse battery";
const OPERATOR = "Example Operator";
const CONTACT = "contact@example.com";

async function signUp(page: Page): Promise<string> {
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expectSignedInAs(page, email);
	return email;
}

async function expectNoHorizontalScroll(page: Page) {
	const overflow = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	expect(overflow).toBeLessThanOrEqual(0);
}

test("signed out, / shows the home page", async ({ page }) => {
	await page.goto("/");
	await expect(page).toHaveURL("/");
	await expect(
		page.getByRole("heading", { level: 1, name: "Social Media Tool" }),
	).toBeVisible();
	await expect(
		page.getByText(
			"Schedule your videos to LinkedIn, X, TikTok, Bluesky and YouTube from one place, and see how each post does.",
		),
	).toBeVisible();
	await expect(page.getByRole("link", { name: "Sign up" })).toBeVisible();
	await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
	await expect(page.getByRole("textbox")).toHaveCount(0);
	const footer = page.getByRole("contentinfo");
	await expect(
		footer.getByRole("link", { name: "Privacy Policy" }),
	).toBeVisible();
	await expect(
		footer.getByRole("link", { name: "Terms of Service" }),
	).toBeVisible();
	await expect(footer.getByRole("link", { name: CONTACT })).toBeVisible();
	await expectNoHorizontalScroll(page);
});

test("home page buttons go to sign-up and sign-in", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("link", { name: "Sign up" }).click();
	await expect(page).toHaveURL("/sign-up");
	await page.goto("/");
	await page.getByRole("link", { name: "Sign in" }).click();
	await expect(page).toHaveURL("/sign-in");
});

test("signed in, / goes to /channels", async ({ page }) => {
	await signUp(page);
	await page.goto("/");
	await expect(page).toHaveURL("/channels");
});

test("/privacy and /terms load with no session and show the operator", async ({
	page,
}) => {
	for (const [path, title] of [
		["/privacy", "Privacy Policy"],
		["/terms", "Terms of Service"],
	] as const) {
		const response = await page.goto(path);
		expect(response?.status()).toBe(200);
		await expect(page).toHaveURL(path);
		await expect(
			page.getByRole("heading", { level: 1, name: title }),
		).toBeVisible();
		await expect(page.getByRole("main")).toContainText(OPERATOR);
		await expect(
			page.getByRole("main").getByRole("link", { name: CONTACT }).first(),
		).toBeVisible();
		await expectNoHorizontalScroll(page);
	}
});

test("/privacy says which metrics are read, how often, and when they are deleted", async ({
	page,
}) => {
	await page.goto("/privacy");
	const main = page.getByRole("main");
	for (const text of [
		"About 1 hour, 1 day, 7 days and 30 days after a post goes out (not at 1 hour for X), we read its view, like, comment and share counts.",
		"we also read the watch time, the average view duration and the share of the video that people watched, and the audience of your channel by age group and gender.",
		"These are aggregate figures from YouTube. No viewer is identified.",
		"We read the follower count of each account every day (every week for X).",
		"This history is kept until you disconnect the account, and then it is deleted at once, or until you delete your account.",
		"A platform's own rules on stored data also apply. For YouTube, see the YouTube API Services Terms of Service.",
	]) {
		await expect(main).toContainText(text);
	}
});

for (const path of [
	"/sign-in",
	"/sign-up",
	"/forgot-password",
	"/reset-password?token=abc",
]) {
	test(`${path.split("?")[0]} has the footer, and its links work`, async ({
		page,
	}) => {
		await page.goto(path);
		const footer = page.getByRole("contentinfo");
		await expect(footer.getByRole("link", { name: CONTACT })).toBeVisible();
		await footer.getByRole("link", { name: "Privacy Policy" }).click();
		await expect(page).toHaveURL("/privacy");
		await page.goto(path);
		await page
			.getByRole("contentinfo")
			.getByRole("link", { name: "Terms of Service" })
			.click();
		await expect(page).toHaveURL("/terms");
	});
}

test("the sign-up page shows the agreement line with both links", async ({
	page,
}) => {
	await page.goto("/sign-up");
	const line = page.getByText("By signing up, you agree to the", {
		exact: false,
	});
	await expect(line).toContainText(
		"By signing up, you agree to the Terms of Service (opens in a new tab) and the Privacy Policy (opens in a new tab).",
	);
	await expect(
		line.getByRole("link", { name: /Terms of Service/ }),
	).toHaveAttribute("href", "/terms");
	await expect(
		line.getByRole("link", { name: /Privacy Policy/ }),
	).toHaveAttribute("href", "/privacy");
});

test("Settings links to the Privacy Policy and Terms of Service", async ({
	page,
}) => {
	await signUp(page);
	await page.goto("/settings");
	const legal = page.getByRole("navigation", { name: "Legal" });
	await legal.getByRole("link", { name: "Privacy Policy" }).click();
	await expect(page).toHaveURL("/privacy");
	await page.goto("/settings");
	await page
		.getByRole("navigation", { name: "Legal" })
		.getByRole("link", { name: "Terms of Service" })
		.click();
	await expect(page).toHaveURL("/terms");
});

for (const path of ["/", "/privacy", "/terms", "/sign-up"]) {
	for (const theme of ["light", "dark"] as const) {
		test(`${path} has no serious axe violations in ${theme} theme`, async ({
			page,
		}) => {
			await page.goto(path);
			await page.waitForLoadState("networkidle");
			await expectNoSeriousAxeViolations(page, theme);
		});
	}
}
