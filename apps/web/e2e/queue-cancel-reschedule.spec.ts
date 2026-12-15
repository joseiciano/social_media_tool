import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	expect,
	expectSignedInAs,
	postRowFor,
	setPostStatusFor,
	test,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";

let email = "";

async function signUp(page: Page, address: string) {
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(address);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
}

test.beforeEach(async ({ page }) => {
	email = `e2e-${crypto.randomUUID()}@example.test`;
	await signUp(page, email);
	await expectSignedInAs(page, email);
});

function noon(days: number): Date {
	const date = new Date();
	date.setHours(12, 0, 0, 0);
	date.setDate(date.getDate() + days);
	return date;
}

const pad = (value: number) => String(value).padStart(2, "0");
const dateText = (date: Date) =>
	`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

async function seed(caption = "Pasta tomorrow") {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	return addPostFor(email, {
		handle: "@tt",
		caption,
		status: "scheduled",
		scheduledAt: noon(1),
	});
}

const dialog = (page: Page) =>
	page.getByRole("dialog", { name: "Post details" });

async function openDetails(page: Page, postId: string) {
	await page.goto(`/queue?post=${postId}`);
	await page.waitForLoadState("networkidle");
	await expect(dialog(page)).toBeVisible();
	await expect(dialog(page).getByText("Scheduled for")).toBeVisible();
}

test("cancel asks inline first, Keep post changes nothing, Cancel post ends the post, all by keyboard", async ({
	page,
}) => {
	const postId = await seed();
	await openDetails(page, postId);
	const cancel = dialog(page).getByRole("button", { name: "Cancel post" });
	await cancel.focus();
	await page.keyboard.press("Enter");
	await expect(
		dialog(page).getByText("Cancel this post? It will not be published."),
	).toBeVisible();
	await expect(dialog(page)).toBeVisible();
	const keep = dialog(page).getByRole("button", { name: "Keep post" });
	await expect(keep).toBeFocused();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await page.keyboard.press("Enter");
	await expect(
		dialog(page).getByText("Cancel this post? It will not be published."),
	).toBeHidden();
	await expect(cancel).toBeFocused();
	expect((await postRowFor(postId)).status).toBe("scheduled");

	await page.keyboard.press("Enter");
	await expect(keep).toBeFocused();
	await page.keyboard.press("Shift+Tab");
	await expect(
		dialog(page).getByRole("button", { name: "Cancel post" }),
	).toBeFocused();
	await page.keyboard.press("Enter");
	const message = dialog(page).getByText(
		"Post cancelled. It will not be published.",
	);
	await expect(message).toBeVisible();
	await expect(message).toBeFocused();
	await expect(
		dialog(page).getByText("Cancelled", { exact: true }),
	).toBeVisible();
	await expect(
		dialog(page).getByRole("button", { name: "Cancel post" }),
	).toHaveCount(0);
	await expect(
		dialog(page).getByRole("button", { name: "Reschedule" }),
	).toHaveCount(0);
	expect((await postRowFor(postId)).status).toBe("cancelled");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await page.keyboard.press("Escape");
	await expect(dialog(page)).toBeHidden();
	await expect(
		page.getByRole("listitem").filter({ hasText: "Pasta tomorrow" }),
	).toContainText("Cancelled");
});

test("reschedule moves the post: Discard keeps it, a past time is refused, Save moves it", async ({
	page,
}) => {
	const postId = await seed();
	await openDetails(page, postId);
	const before = await postRowFor(postId);
	const reschedule = dialog(page).getByRole("button", { name: "Reschedule" });
	await reschedule.focus();
	await page.keyboard.press("Enter");
	const date = dialog(page).getByLabel("Date");
	const time = dialog(page).getByLabel("Time");
	await expect(date).toBeFocused();
	await expect(date).toHaveValue(dateText(noon(1)));
	await expect(time).toHaveValue("12:00");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await date.fill(dateText(noon(5)));
	await dialog(page).getByRole("button", { name: "Discard" }).click();
	await expect(date).toBeHidden();
	await expect(reschedule).toBeFocused();
	expect(await postRowFor(postId)).toMatchObject({ version: 1 });

	await page.keyboard.press("Enter");
	await date.fill(dateText(noon(-1)));
	await expect(
		dialog(page).getByText("Choose a time at least a minute from now."),
	).toBeVisible();
	await expect(
		dialog(page).getByRole("button", { name: "Save" }),
	).toBeDisabled();
	await date.fill(dateText(noon(400)));
	await expect(
		dialog(page).getByText("Choose a time less than a year from now."),
	).toBeVisible();

	await date.fill(dateText(noon(3)));
	await time.fill("15:30");
	await time.press("Enter");
	const message = dialog(page).getByText(/^Post moved to /);
	await expect(message).toBeVisible();
	await expect(message).toBeFocused();
	await expect(message).toContainText("3:30 PM");
	await expect(dialog(page).getByText("Job status")).toBeVisible();
	const after = await postRowFor(postId);
	expect(after.version).toBe(2);
	expect(after.status).toBe("scheduled");
	expect(after.scheduledAt.getTime()).toBe(
		new Date(
			noon(3).getFullYear(),
			noon(3).getMonth(),
			noon(3).getDate(),
			15,
			30,
		).getTime(),
	);
	expect(after.scheduledAt.getTime()).not.toBe(before.scheduledAt.getTime());
	await expect(dialog(page).getByText(`publish-${postId}-v2`)).toBeVisible();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

test("a post that started publishing cannot be cancelled and the dialog says so", async ({
	page,
}) => {
	const postId = await seed();
	await openDetails(page, postId);
	await setPostStatusFor(postId, "publishing");
	await dialog(page).getByRole("button", { name: "Cancel post" }).click();
	await dialog(page).getByRole("button", { name: "Cancel post" }).click();
	await expect(dialog(page).getByRole("alert")).toHaveText(
		"This post is already publishing. It cannot be cancelled.",
	);
	await expect(
		dialog(page).getByRole("button", { name: "Cancel post" }),
	).toHaveCount(0);
	expect((await postRowFor(postId)).status).not.toBe("cancelled");
});

test("another user's post id is refused and the post is left alone", async ({
	page,
	browser,
}) => {
	const mine = await seed();
	const other = await browser.newContext();
	const otherPage = await other.newPage();
	const address = `e2e-${crypto.randomUUID()}@example.test`;
	await signUp(otherPage, address);
	await addChannelFor(address, { platform: "tiktok", handle: "@victim" });
	const theirs = await addPostFor(address, {
		handle: "@victim",
		caption: "Not yours",
		status: "scheduled",
		scheduledAt: noon(2),
	});
	await other.close();

	await openDetails(page, mine);
	await page.route("**/_serverFn/**", async (route) => {
		const body = route.request().postData();
		await route.continue(
			body?.includes(mine) ? { postData: body.replace(mine, theirs) } : {},
		);
	});
	await dialog(page).getByRole("button", { name: "Cancel post" }).click();
	await dialog(page).getByRole("button", { name: "Cancel post" }).click();
	await expect(dialog(page).getByRole("alert")).toHaveText(
		"This post changed. Reload the Queue.",
	);
	expect((await postRowFor(theirs)).status).toBe("scheduled");
	expect((await postRowFor(mine)).status).toBe("scheduled");

	await dialog(page).getByRole("button", { name: "Reschedule" }).click();
	await dialog(page)
		.getByLabel("Date")
		.fill(dateText(noon(6)));
	await dialog(page).getByRole("button", { name: "Save" }).click();
	await expect(dialog(page).getByRole("alert")).toHaveText(
		"This post changed. Reload the Queue.",
	);
	expect(await postRowFor(theirs)).toMatchObject({
		status: "scheduled",
		version: 1,
	});
});
