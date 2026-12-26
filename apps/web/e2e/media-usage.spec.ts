import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	createProfileFor,
	expect,
	expectSignedInAs,
	publishPostFor,
	test,
	videosFor,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
let email = "";

test.beforeEach(async ({ page }) => {
	email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill("correct horse battery");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	await page.waitForLoadState("networkidle");
	await createProfileFor(email, "Cooking");
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
});

async function upload(page: Page, name: string) {
	const bytes = buildMp4({
		width: 640,
		height: 360,
		durationSeconds: 12,
		extraBytes: 1_000_000,
	});
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "Cooking" }).click(),
	]);
	await chooser.setFiles({
		name,
		mimeType: "video/mp4",
		buffer: Buffer.from(bytes),
	});
	await expect(page.getByText(`Uploaded ${name}.`)).toBeVisible();
}

test("a video used by scheduled posts says so and cannot be deleted; after the posts finish it can", async ({
	page,
}) => {
	await upload(page, "clip.mp4");
	await addChannelFor(email, {
		platform: "tiktok",
		handle: "@tt",
		profile: "Cooking",
	});
	const tomorrow = new Date(Date.now() + 86_400_000);
	const first = await addPostFor(email, {
		handle: "@tt",
		caption: "one",
		status: "scheduled",
		scheduledAt: tomorrow,
		videoName: "clip.mp4",
	});
	const second = await addPostFor(email, {
		handle: "@tt",
		caption: "two",
		status: "scheduled",
		scheduledAt: tomorrow,
		videoName: "clip.mp4",
	});

	await page.reload();
	await page.waitForLoadState("networkidle");
	const card = page.getByRole("listitem").filter({ hasText: "clip.mp4" });
	await expect(card.getByTestId("video-usage")).toHaveText(
		"Used by 2 scheduled posts",
	);
	await expect(
		card.getByRole("button", { name: "Delete clip.mp4" }),
	).toBeDisabled();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await publishPostFor(first);
	await page.reload();
	await page.waitForLoadState("networkidle");
	await expect(card.getByTestId("video-usage")).toHaveText(
		"Used by 1 scheduled post",
	);

	await publishPostFor(second);
	await page.reload();
	await page.waitForLoadState("networkidle");
	await expect(card.getByTestId("video-usage")).toHaveCount(0);
	await card.getByRole("button", { name: "Delete clip.mp4" }).click();
	await page
		.getByRole("dialog", { name: "Delete video" })
		.getByRole("button", { name: "Delete", exact: true })
		.click();
	await expect(page.getByText("Video deleted.")).toBeVisible();
	expect(await videosFor(email)).toEqual([]);
});
