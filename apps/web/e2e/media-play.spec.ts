import { buildMp4, realWebm } from "@app/media/testing";
import type { Locator, Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import { createProfileFor, expect, expectSignedInAs, test } from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";
const problems: string[] = [];

test.beforeEach(async ({ page }) => {
	problems.length = 0;
	page.on("console", (message) => {
		if (message.type() === "error") problems.push(message.text());
	});
	page.on("pageerror", (error) => problems.push(error.message));
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	await page.waitForLoadState("networkidle");
	await createProfileFor(email, "Cooking");
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
});

async function upload(
	page: Page,
	name: string,
	bytes: Uint8Array,
	mimeType: string,
) {
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "Cooking" }).click(),
	]);
	await chooser.setFiles({ name, mimeType, buffer: Buffer.from(bytes) });
	await expect(page.getByText(`Uploaded ${name}.`)).toBeVisible();
	return page.getByRole("listitem").filter({ hasText: name });
}

const isPaused = (card: Locator) =>
	card.locator("video").evaluate((video: HTMLVideoElement) => video.paused);

test("a card shows the first frame, plays and pauses in place, and passes axe", async ({
	page,
}) => {
	const card = await upload(page, "clip.webm", realWebm, "video/webm");
	const video = card.locator("video");
	await expect(video).toHaveAttribute("preload", "metadata");
	await expect
		.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
		.toBeGreaterThanOrEqual(2);
	expect(await video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(160);
	expect(await isPaused(card)).toBe(true);

	await card.getByRole("button", { name: "Play clip.webm" }).click();
	const pause = card.getByRole("button", { name: "Pause clip.webm" });
	await expect(pause).toBeVisible();
	await expect.poll(() => isPaused(card)).toBe(false);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await pause.click();
	await expect(
		card.getByRole("button", { name: "Play clip.webm" }),
	).toBeVisible();
	expect(await isPaused(card)).toBe(true);
	expect(problems).toEqual([]);
});

test("the play button has a focus ring and works with Enter and Space", async ({
	page,
}) => {
	const card = await upload(page, "keys.webm", realWebm, "video/webm");
	const button = card.getByRole("button", { name: "Play keys.webm" });
	await button.focus();
	await page.keyboard.press("Tab");
	await page.keyboard.press("Shift+Tab");
	await expect(button).toBeFocused();
	const ring = await button
		.locator("span")
		.first()
		.evaluate((span) => getComputedStyle(span).boxShadow);
	expect(ring).not.toBe("none");

	await card.locator("video").evaluate((v: HTMLVideoElement) => {
		v.loop = true;
	});
	await page.keyboard.press("Enter");
	await expect.poll(() => isPaused(card)).toBe(false);
	await page.keyboard.press("Space");
	await expect.poll(() => isPaused(card)).toBe(true);
	await page.keyboard.press("Space");
	await expect.poll(() => isPaused(card)).toBe(false);
});

test("starting one video pauses the other", async ({ page }) => {
	const first = await upload(page, "one.webm", realWebm, "video/webm");
	const second = await upload(page, "two.webm", realWebm, "video/webm");
	await first.getByRole("button", { name: "Play one.webm" }).click();
	await expect.poll(() => isPaused(first)).toBe(false);
	await second.getByRole("button", { name: "Play two.webm" }).click();
	await expect.poll(() => isPaused(second)).toBe(false);
	await expect.poll(() => isPaused(first)).toBe(true);
});

test("a file the browser cannot decode keeps the gradient and play icon", async ({
	page,
}) => {
	const card = await upload(
		page,
		"broken.mp4",
		buildMp4({ width: 640, height: 360, durationSeconds: 5 }),
		"video/mp4",
	);
	await expect(card.locator("video")).toHaveCount(0);
	await expect(card.getByRole("button", { name: /^Play / })).toHaveCount(0);
	const preview = card.locator("div.aspect-video");
	await expect(preview).toHaveClass(/bg-gradient-to-br/);
	await expect(preview.locator("svg")).toHaveCount(1);
	await expect(card.getByText("0:05").first()).toBeVisible();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	expect(problems).toEqual([]);
});

test("an error event on the video swaps in the gradient", async ({ page }) => {
	const card = await upload(page, "late.webm", realWebm, "video/webm");
	await card
		.locator("video")
		.evaluate((video) => video.dispatchEvent(new Event("error")));
	await expect(card.locator("video")).toHaveCount(0);
	await expect(card.locator("div.aspect-video svg")).toHaveCount(1);
	expect(problems).toEqual([]);
});
