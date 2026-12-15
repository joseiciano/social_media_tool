import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	expect,
	expectSignedInAs,
	postRowFor,
	test,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";
const VIDEO = "retry.mp4";
const SENTENCE =
	"We do not know if this post was published. Check Fake before you retry.";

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
	await page.waitForLoadState("networkidle");
});

test.afterEach(async ({ page }) => {
	await page.request.post("/__dev/fake-platform/faults", {
		data: { publish: "ok" },
	});
});

async function setPublishFault(page: Page, publish: string) {
	const response = await page.request.post("/__dev/fake-platform/faults", {
		data: { publish },
	});
	expect(response.ok()).toBe(true);
}

async function connectFake(page: Page, handle: string) {
	await page.goto("/channels");
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Connect account" }).click();
	await page
		.getByRole("dialog", { name: "Connect an account" })
		.getByRole("button", { name: "Connect Fake" })
		.click();
	await expect(page).toHaveURL(/\/__dev\/fake-oauth\/authorize/);
	await page.getByLabel("Handle").fill(handle);
	await page.getByRole("button", { name: "Allow" }).click();
	await expect(page).toHaveURL(/\/channels\?result=/);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Account connected.",
	);
}

async function upload(page: Page) {
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "My content" }).click(),
	]);
	await chooser.setFiles({
		name: VIDEO,
		mimeType: "video/mp4",
		buffer: Buffer.from(
			buildMp4({
				width: 640,
				height: 360,
				durationSeconds: 30,
				extraBytes: 200_000,
			}),
		),
	});
	await expect(page.getByText(`Uploaded ${VIDEO}.`)).toBeVisible();
}

async function failedPost(
	page: Page,
	errorKind: "permanent" | "unknown_outcome" | "stopped",
) {
	await connectFake(page, "ada");
	await upload(page);
	return addPostFor(email, {
		handle: "@ada",
		caption: "Retry me",
		status: "failed",
		scheduledAt: new Date(Date.now() - 3_600_000),
		errorKind,
		errorMessage: "It failed before.",
		videoName: VIDEO,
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

async function untilStatus(postId: string, status: string) {
	await expect(async () => {
		expect((await postRowFor(postId)).status).toBe(status);
	}).toPass({ timeout: 30_000 });
}

test("a permanent failure retries at once, fails again with the Fake fault, then publishes", async ({
	page,
}) => {
	const postId = await failedPost(page, "permanent");
	await openDetails(page, postId);
	const retry = dialog(page).getByRole("button", { name: "Retry now" });
	await expect(retry).toBeEnabled();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await setPublishFault(page, "permanent");
	await retry.focus();
	await page.keyboard.press("Enter");
	const started = dialog(page).getByText(
		"Retry started. The post is publishing.",
	);
	await expect(started).toBeVisible();
	await expect(started).toBeFocused();
	await expect.poll(async () => (await postRowFor(postId)).version).toBe(2);
	await untilStatus(postId, "failed");
	await page.reload();
	await expect(dialog(page).getByText(/Fake platform refused/)).toBeVisible();

	await setPublishFault(page, "ok");
	await dialog(page).getByRole("button", { name: "Retry now" }).click();
	await untilStatus(postId, "published");
	expect((await postRowFor(postId)).version).toBe(3);
	await page.reload();
	await expect(
		dialog(page).getByText("Published", { exact: true }),
	).toBeVisible();
	await expect(
		dialog(page).getByRole("button", { name: "Retry now" }),
	).toHaveCount(0);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});

for (const kind of ["unknown_outcome", "stopped"] as const) {
	test(`${kind} asks first with the sentence; Do not retry changes nothing; Retry anyway publishes, by keyboard`, async ({
		page,
	}) => {
		const postId = await failedPost(page, kind);
		await openDetails(page, postId);
		const retry = dialog(page).getByRole("button", { name: "Retry now" });
		await retry.focus();
		await page.keyboard.press("Enter");
		await expect(dialog(page).getByText(SENTENCE)).toBeVisible();
		const keep = dialog(page).getByRole("button", { name: "Do not retry" });
		await expect(keep).toBeFocused();
		await expect(
			dialog(page).getByRole("button", { name: "Retry anyway" }),
		).toBeVisible();
		for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

		await page.keyboard.press("Enter");
		await expect(dialog(page).getByText(SENTENCE)).toBeHidden();
		await expect(retry).toBeFocused();
		expect(await postRowFor(postId)).toMatchObject({
			status: "failed",
			version: 1,
		});

		await page.keyboard.press("Enter");
		await page.keyboard.press("Shift+Tab");
		await expect(
			dialog(page).getByRole("button", { name: "Retry anyway" }),
		).toBeFocused();
		await page.keyboard.press("Enter");
		await untilStatus(postId, "published");
		expect((await postRowFor(postId)).version).toBe(2);
	});
}

test("a sign-in that needs renewing blocks Retry now with the reason and a Reconnect link", async ({
	page,
}) => {
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@tt",
		reconnect: true,
	});
	const postId = await addPostFor(email, {
		handle: "@tt",
		caption: "Blocked",
		status: "failed",
		scheduledAt: new Date(Date.now() - 3_600_000),
		errorMessage: "Sign-in expired.",
	});
	await openDetails(page, postId);
	const retry = dialog(page).getByRole("button", { name: "Retry now" });
	await expect(retry).toHaveAttribute("aria-disabled", "true");
	await expect(retry).toHaveAccessibleDescription(
		/Reconnect TikTok \(@tt\) first\./,
	);
	await expect(
		dialog(page).getByText(/Reconnect TikTok \(@tt\) first\./),
	).toBeVisible();
	await retry.focus();
	await page.keyboard.press("Enter");
	await expect(dialog(page).getByText(SENTENCE)).toHaveCount(0);
	expect((await postRowFor(postId)).status).toBe("failed");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await dialog(page).getByRole("link", { name: "Reconnect" }).click();
	await expect(page).toHaveURL(/\/channels/);
});

test("a deleted video blocks Retry now with the reason", async ({ page }) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	const postId = await addPostFor(email, {
		handle: "@tt",
		caption: "No video",
		status: "failed",
		scheduledAt: new Date(Date.now() - 3_600_000),
		errorMessage: "The video is no longer in the library.",
	});
	await openDetails(page, postId);
	const retry = dialog(page).getByRole("button", { name: "Retry now" });
	await expect(retry).toHaveAttribute("aria-disabled", "true");
	await expect(
		dialog(page).getByText(
			"The video is no longer in the library. Make a new post to publish this video again.",
		),
	).toBeVisible();
	await retry.focus();
	await page.keyboard.press("Enter");
	expect((await postRowFor(postId)).status).toBe("failed");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});
