import { getDb, withStepDb } from "@app/db";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addChannelSampleFor,
	addPostFor,
	addReadingFor,
	expect,
	expectSignedInAs,
	openSidebar,
	test,
} from "./fixtures";

const PASSWORD = "correct horse battery";
const LANDING_MESSAGE =
	"Account deletion started. Your data is deleted in the background. You cannot sign in to this account again.";

const dbConfig = {
	connectionString:
		process.env.DATABASE_URL ??
		"postgres://postgres:postgres@postgres:5432/app?sslmode=disable",
	wsProxy: process.env.DB_WS_PROXY ?? "localhost:54321/v1",
};

async function accountRows(email: string): Promise<number> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT count(*) AS n FROM "user" WHERE email = $1`,
			[email],
		);
		return Number(result.rows[0]?.n);
	});
}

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

async function openDialog(page: Page) {
	await page.getByRole("button", { name: "Delete account…" }).click();
	const dialog = page.getByRole("dialog", { name: "Delete account" });
	await expect(dialog).toBeVisible();
	await expect(dialog.getByText("1 profile is deleted.")).toBeVisible();
	return dialog;
}

test("Settings: the Delete account section opens a confirmation with the summary lines and both fixed sentences", async ({
	page,
}) => {
	await signUp(page);
	await openSettings(page);
	await expect(
		page.getByRole("region", { name: "Delete account" }),
	).toBeVisible();
	const dialog = await openDialog(page);
	await expect(dialog).toContainText(
		"Your sign-in email and password are deleted.",
	);
	await expect(dialog).toContainText(
		"Posts that are already published stay on the platforms. Delete them there if you want them gone.",
	);
});

test("Delete account: the delete button stays disabled until the email matches exactly and the password is not empty", async ({
	page,
}) => {
	const email = await signUp(page);
	await openSettings(page);
	const dialog = await openDialog(page);
	const submit = dialog.getByRole("button", {
		name: "Delete account permanently",
	});
	const emailField = dialog.getByLabel(/^Type .* to confirm$/);
	const passwordField = dialog.getByLabel("Password");

	await expect(submit).toBeDisabled();
	await passwordField.fill(PASSWORD);
	await expect(submit).toBeDisabled();
	await emailField.fill(email.slice(0, -1));
	await expect(submit).toBeDisabled();
	await emailField.fill(email.toUpperCase());
	await expect(submit).toBeDisabled();
	await emailField.fill(email);
	await expect(submit).toBeEnabled();
	await passwordField.fill("");
	await expect(submit).toBeDisabled();
});

test("Delete account: a wrong password shows the error and deletes nothing; the right one lands on sign-in and the old password fails", async ({
	page,
}) => {
	const email = await signUp(page);
	await openSettings(page);
	const dialog = await openDialog(page);
	const submit = dialog.getByRole("button", {
		name: "Delete account permanently",
	});
	await dialog.getByLabel(/^Type .* to confirm$/).fill(email);
	await dialog.getByLabel("Password").fill("not the password");
	await submit.click();
	await expect(dialog.getByRole("alert")).toHaveText("Password is incorrect.");
	await expect(dialog).toBeVisible();
	await page.reload();
	await expectSignedInAs(page, email);

	await openSettings(page);
	const again = await openDialog(page);
	await again.getByLabel(/^Type .* to confirm$/).fill(email);
	await again.getByLabel("Password").fill(PASSWORD);
	await again
		.getByRole("button", { name: "Delete account permanently" })
		.click();

	await expect(page).toHaveURL(/\/sign-in\?notice=account-deleted$/);
	await expect(page.getByRole("status")).toHaveText(LANDING_MESSAGE);

	await expect.poll(() => accountRows(email), { timeout: 30_000 }).toBe(0);
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"Incorrect email or password.",
	);
	await expect(page).toHaveURL(/\/sign-in/);
});

test("Delete account: a failed start shows its message and keeps the user signed in", async ({
	page,
}) => {
	const email = await signUp(page);
	await openSettings(page);
	const dialog = await openDialog(page);
	await page.route("**/_serverFn/**", (route) =>
		route.request().method() === "POST"
			? route.fulfill({
					status: 503,
					json: {
						error: { code: "DELETION_START_FAILED", message: "internal text" },
					},
				})
			: route.continue(),
	);
	await dialog.getByLabel(/^Type .* to confirm$/).fill(email);
	await dialog.getByLabel("Password").fill(PASSWORD);
	await dialog
		.getByRole("button", { name: "Delete account permanently" })
		.click();
	await expect(dialog.getByRole("alert")).toHaveText(
		"Account deletion could not start. Try again.",
	);
	await expect(page).toHaveURL(/\/settings/);
});

test("Delete account dialog: focus moves in, Tab and Shift+Tab stay inside, Escape and Cancel close it and return focus", async ({
	page,
}) => {
	await signUp(page);
	await openSettings(page);
	const trigger = page.getByRole("button", { name: "Delete account…" });
	const dialog = await openDialog(page);
	const emailField = dialog.getByLabel(/^Type .* to confirm$/);
	const cancel = dialog.getByRole("button", { name: "Cancel" });
	await expect(emailField).toBeFocused();

	await page.keyboard.press("Shift+Tab");
	await expect(cancel).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(emailField).toBeFocused();

	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	await expect(trigger).toBeFocused();

	await trigger.click();
	await expect(dialog).toBeVisible();
	await cancel.click();
	await expect(dialog).toBeHidden();
	await expect(trigger).toBeFocused();
});

for (const theme of ["light", "dark"] as Theme[]) {
	for (const state of ["closed", "open"]) {
		test(`Settings with the Delete account dialog ${state} has no serious axe violations in ${theme} theme`, async ({
			page,
		}) => {
			await page.emulateMedia({ colorScheme: "light" });
			await signUp(page);
			await openSettings(page);
			if (theme === "dark") {
				await page.getByRole("switch", { name: "Dark mode" }).click();
			}
			if (state === "open") await openDialog(page);
			await expectNoSeriousAxeViolations(page, theme);
		});
	}
}

test("sign-in: the notice shows only for the fixed key", async ({ page }) => {
	await page.goto("/sign-in?notice=account-deleted");
	await expect(page.getByRole("status")).toHaveText(LANDING_MESSAGE);
	await page.goto("/sign-in?notice=Hello%20there");
	await page.waitForLoadState("networkidle");
	await expect(page.getByText("Hello there")).toHaveCount(0);
	await expect(page.getByRole("status")).toHaveCount(0);
});

test("sign-in: a pending deletion shows its own message, not the generic error", async ({
	page,
}) => {
	await page.goto("/sign-in");
	await page.waitForLoadState("networkidle");
	await page.route("**/api/auth/sign-in/email", (route) =>
		route.fulfill({
			status: 403,
			json: {
				code: "ACCOUNT_DELETION_PENDING",
				message: "This account is being deleted.",
			},
		}),
	);
	await page.getByLabel("Email").fill("someone@example.test");
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"This account is being deleted.",
	);
});

for (const theme of ["light", "dark"] as Theme[]) {
	test(`Delete account says how much metric history is deleted, ${theme} theme`, async ({
		page,
	}) => {
		await page.emulateMedia({ colorScheme: theme });
		const email = await signUp(page);
		await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
		await addChannelFor(email, { platform: "x", handle: "@xx" });
		for (const handle of ["@tt", "@xx"]) {
			const postId = await addPostFor(email, {
				handle,
				caption: `post ${handle}`,
				status: "published",
				scheduledAt: new Date(Date.now() - 86_400_000),
			});
			await addReadingFor(postId, { views: 10, likes: 1, comments: 0 });
			await addChannelSampleFor(email, handle, {
				followers: 5,
				capturedAt: new Date(),
			});
		}
		await openSettings(page);
		const dialog = await openDialog(page);
		await expect(
			dialog.getByText("Metric history of 2 posts and 2 accounts is deleted."),
		).toBeVisible();
		await expectNoSeriousAxeViolations(page, theme);
	});
}

test("Delete account shows no metric history line when nothing is read yet", async ({
	page,
}) => {
	await signUp(page);
	await openSettings(page);
	const dialog = await openDialog(page);
	await expect(dialog.getByText(/Metric history/)).toHaveCount(0);
});
