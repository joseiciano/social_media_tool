import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { expect, expectSignedInAs, openSidebar, test } from "./fixtures";

const PASSWORD = "correct horse battery";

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

async function openSettings(page: Page) {
	await openSidebar(page);
	await page.getByRole("button", { name: /Account menu/ }).click();
	await page.getByRole("menuitem", { name: "Settings" }).click();
	await expect(
		page.getByRole("heading", { level: 1, name: "Settings" }),
	).toBeVisible();
	await page.waitForLoadState("networkidle");
}

function isDark(page: Page): Promise<boolean> {
	return page.evaluate(() =>
		document.documentElement.classList.contains("dark"),
	);
}

test("Settings: turn dark mode on, reload, it stays; turn it off, reload, it stays off", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	await signUp(page);
	await openSettings(page);

	const darkMode = page.getByRole("switch", { name: "Dark mode" });
	await expect(darkMode).toHaveAttribute("aria-checked", "false");
	await darkMode.click();
	await expect(darkMode).toHaveAttribute("aria-checked", "true");
	expect(await isDark(page)).toBe(true);

	await page.reload();
	await expect(darkMode).toHaveAttribute("aria-checked", "true");
	expect(await isDark(page)).toBe(true);

	await darkMode.click();
	await page.reload();
	await expect(darkMode).toHaveAttribute("aria-checked", "false");
	expect(await isDark(page)).toBe(false);
});

test("Settings: Appearance and Account show the email, Reset password and Sign out", async ({
	page,
}) => {
	const email = await signUp(page);
	await openSettings(page);
	await expect(
		page.getByRole("heading", { level: 2, name: "Appearance" }),
	).toBeVisible();
	const account = page.getByRole("region", { name: "Account", exact: true });
	await expect(account).toContainText(email);
	await expect(account.getByRole("button", { name: "Sign out" })).toBeVisible();

	await account.getByRole("button", { name: "Reset password" }).click();
	await expect(account.getByRole("status")).toContainText(
		`We sent a reset link to ${email}.`,
	);
});

test("Settings: Sign out returns to sign-in", async ({ page }) => {
	await signUp(page);
	await openSettings(page);
	await page
		.getByRole("region", { name: "Account", exact: true })
		.getByRole("button", { name: "Sign out" })
		.click();
	await expect(page).toHaveURL(/\/sign-in$/);
});

test("Settings: a failed sign-out shows its own message and keeps the page", async ({
	page,
}) => {
	await signUp(page);
	await openSettings(page);
	await page.route("**/api/auth/sign-out", (route) =>
		route.fulfill({ status: 500, json: { message: "boom" } }),
	);
	await page
		.getByRole("region", { name: "Account", exact: true })
		.getByRole("button", { name: "Sign out" })
		.click();
	await expect(page.getByRole("alert")).toHaveText(
		"Could not sign out. Try again.",
	);
	await expect(page).toHaveURL(/\/settings/);
});

test("on a dark device the switch looks on before the app scripts run", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto("/sign-in");
	await page.route("**/*", (route) =>
		route.request().resourceType() === "script" &&
		new URL(route.request().url()).pathname !== "/sign-in"
			? route.abort()
			: route.continue(),
	);
	await page.reload();
	const thumb = page
		.getByRole("switch", { name: "Dark mode" })
		.locator("span span");
	await expect(thumb).toHaveCSS("translate", "20px");
});

test("with nothing stored the theme follows the device setting", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto("/sign-in");
	expect(await isDark(page)).toBe(true);
	await page.emulateMedia({ colorScheme: "light" });
	await page.reload();
	expect(await isDark(page)).toBe(false);
});

test("a stored choice wins over the device setting", async ({ page }) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.goto("/sign-in");
	await page.evaluate(() => localStorage.setItem("theme", "light"));
	await page.reload();
	expect(await isDark(page)).toBe(false);
});

test("the head script applies the theme before the app scripts run", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "light" });
	await page.goto("/sign-in");
	await page.evaluate(() => localStorage.setItem("theme", "dark"));
	await page.route("**/*", (route) =>
		route.request().resourceType() === "script" &&
		new URL(route.request().url()).pathname !== "/sign-in"
			? route.abort()
			: route.continue(),
	);
	await page.reload();
	expect(await isDark(page)).toBe(true);
});

test("blocked storage does not break the page", async ({ page }) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.addInitScript(() => {
		Object.defineProperty(window, "localStorage", {
			get() {
				throw new Error("blocked");
			},
		});
	});
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await page.goto("/sign-in");
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("heading", { level: 1, name: "Sign in" }),
	).toBeVisible();
	expect(await isDark(page)).toBe(true);
	await page.getByRole("switch", { name: "Dark mode" }).click();
	expect(await isDark(page)).toBe(false);
	expect(errors).toEqual([]);
});

for (const path of [
	"/sign-in",
	"/sign-up",
	"/forgot-password",
	"/reset-password?token=abc",
]) {
	test(`${path.split("?")[0]}: the top right switch turns dark mode on and keeps it after a reload`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: "light" });
		await page.goto(path);
		await page.waitForLoadState("networkidle");
		const darkMode = page.getByRole("switch", { name: "Dark mode" });
		await darkMode.click();
		await expect(darkMode).toHaveAttribute("aria-checked", "true");
		expect(await isDark(page)).toBe(true);
		await page.reload();
		await expect(darkMode).toHaveAttribute("aria-checked", "true");
		expect(await isDark(page)).toBe(true);
	});
}

for (const theme of ["light", "dark"] as Theme[]) {
	test(`Settings has no serious axe violations in ${theme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: "light" });
		await signUp(page);
		await openSettings(page);
		if (theme === "dark") {
			await page.getByRole("switch", { name: "Dark mode" }).click();
		}
		await expectNoSeriousAxeViolations(page, theme);
	});
}
