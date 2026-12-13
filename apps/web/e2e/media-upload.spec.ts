import { buildMp4 } from "@app/media/testing";
import type { Page, Route } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	createProfileFor,
	expect,
	expectSignedInAs,
	openSidebar,
	test,
	videosFor,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";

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
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
});

async function axeBothThemes(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

function mp4(options: { extraBytes?: number } = {}) {
	return buildMp4({
		width: 640,
		height: 360,
		durationSeconds: 65,
		extraBytes: options.extraBytes ?? 2_000_000,
	});
}

async function chooseFile(
	page: Page,
	open: () => Promise<void>,
	file: { name: string; mimeType: string; buffer: Buffer },
) {
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		open(),
	]);
	await chooser.setFiles(file);
}

/** Holds every PUT to the given part number until `release` is called. */
async function holdPart(page: Page, partNumber: number) {
	const held: Route[] = [];
	let released = false;
	await page.route(`**/files/uploads/*/parts/${partNumber}`, async (route) => {
		if (released) await route.continue();
		else held.push(route);
	});
	return {
		async release() {
			released = true;
			for (const route of held.splice(0)) await route.continue();
		},
	};
}

async function selectProfile(page: Page, name: string | RegExp) {
	await openSidebar(page);
	await page
		.getByRole("list", { name: "Show profile" })
		.getByRole("link", { name })
		.click();
	await page.waitForLoadState("networkidle");
}

function titled(page: Page, name: string) {
	return page.getByRole("heading", { name, level: 2 });
}

test("the empty state offers the upload menu, which opens with keys", async ({
	page,
}) => {
	await createProfileFor(email, "Cooking");
	await page.reload();
	await page.waitForLoadState("networkidle");
	await expect(page.getByText("No videos yet")).toBeVisible();
	await expect(page.getByText(/^Videos in All profiles\./)).toBeVisible();
	const trigger = page.getByRole("button", { name: "Upload video" });
	await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	await trigger.focus();
	await page.keyboard.press("ArrowDown");
	await expect(trigger).toHaveAttribute("aria-expanded", "true");
	const items = page.getByRole("menuitem");
	await expect(items).toHaveCount(2);
	await expect(items.first()).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(items.nth(1)).toBeFocused();
	await axeBothThemes(page);
	await page.keyboard.press("Escape");
	await expect(trigger).toHaveAttribute("aria-expanded", "false");
	await expect(trigger).toBeFocused();
});

test("an upload shows progress, then a card with its details, and follows the profile filter", async ({
	page,
}) => {
	await createProfileFor(email, "Cooking");
	await page.reload();
	await page.waitForLoadState("networkidle");

	const bytes = mp4({ extraBytes: 17 * 1024 * 1024 });
	const hold = await holdPart(page, 2);
	await page.getByRole("button", { name: "Upload video" }).click();
	await chooseFile(
		page,
		() => page.getByRole("menuitem", { name: "Cooking" }).click(),
		{ name: "pasta.mp4", mimeType: "video/mp4", buffer: Buffer.from(bytes) },
	);

	const bar = page.getByRole("progressbar", { name: "Upload progress" });
	await expect(bar).toBeVisible();
	await expect(titled(page, "pasta.mp4")).toBeVisible();
	await expect
		.poll(async () => Number(await bar.getAttribute("aria-valuenow")))
		.toBeGreaterThan(0);
	await expect(page.getByText(/^Uploading \d+%$/)).toBeVisible();
	await expect(page.getByRole("button", { name: /^Cancel/ })).toBeVisible();
	await axeBothThemes(page);

	await hold.release();
	const card = page.getByRole("listitem").filter({ hasText: "pasta.mp4" });
	await expect(card.getByText("1:05 · 640×360 ·")).toBeVisible();
	await expect(card).toContainText(
		`${(bytes.length / 1_000_000).toFixed(1)} MB`,
	);
	await expect(card).toContainText("Cooking");
	await expect(bar).toHaveCount(0);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Uploaded pasta.mp4.",
	);
	expect(await videosFor(email)).toEqual([
		{ name: "pasta.mp4", status: "ready" },
	]);
	await axeBothThemes(page);

	await selectProfile(page, "Cooking");
	await expect(
		page.getByRole("button", { name: "Upload to Cooking" }),
	).toBeVisible();
	await expect(titled(page, "pasta.mp4")).toBeVisible();
	await expect(
		page.getByRole("listitem").filter({ hasText: "pasta.mp4" }),
	).not.toContainText("Cooking");

	await selectProfile(page, "All profiles");
	await expect(titled(page, "pasta.mp4")).toBeVisible();
});

test("a video of another profile is hidden when the sidebar picks a profile", async ({
	page,
}) => {
	await createProfileFor(email, "Cooking");
	await page.reload();
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Upload video" }).click();
	await chooseFile(
		page,
		() => page.getByRole("menuitem", { name: "Cooking" }).click(),
		{ name: "soup.mp4", mimeType: "video/mp4", buffer: Buffer.from(mp4()) },
	);
	await expect(page.getByText("Uploaded soup.mp4.")).toBeVisible();
	await openSidebar(page);
	const links = page
		.getByRole("list", { name: "Show profile" })
		.getByRole("link");
	const other = links.filter({ hasNotText: /Cooking|All profiles/ });
	await other.first().click();
	await page.waitForLoadState("networkidle");
	await expect(titled(page, "soup.mp4")).toHaveCount(0);
	await expect(page.getByText("No videos yet")).toBeVisible();
	await expect(page.getByRole("button", { name: /^Upload to / })).toBeVisible();
	await axeBothThemes(page);
});

test("a .txt file is refused at once and a text file named .mp4 shows no card", async ({
	page,
}) => {
	await selectProfile(page, /^(?!All profiles)/);
	await chooseFile(
		page,
		() => page.getByRole("button", { name: /^Upload to / }).click(),
		{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
	);
	const message = page.getByTestId("connect-result");
	await expect(message).toHaveText(
		"Only MP4, MOV and WebM files are supported.",
	);
	await expect(page.getByRole("progressbar")).toHaveCount(0);
	expect(await videosFor(email)).toEqual([]);
	await axeBothThemes(page);

	await chooseFile(
		page,
		() => page.getByRole("button", { name: /Upload to / }).click(),
		{
			name: "fake.mp4",
			mimeType: "video/mp4",
			buffer: Buffer.from("this is not a video, just text"),
		},
	);
	await expect(message).toHaveText(
		"This file is not a video the tool can read.",
	);
	await expect(page.getByRole("progressbar")).toHaveCount(0);
	await expect(titled(page, "fake.mp4")).toHaveCount(0);
	await expect(page.getByText("No videos yet")).toBeVisible();
	expect(await videosFor(email)).toEqual([]);
	await axeBothThemes(page);
});

test("Cancel removes the card and leaves no row", async ({ page }) => {
	await selectProfile(page, /^(?!All profiles)/);
	const hold = await holdPart(page, 1);
	await chooseFile(
		page,
		() => page.getByRole("button", { name: /^Upload to / }).click(),
		{
			name: "slow.mp4",
			mimeType: "video/mp4",
			buffer: Buffer.from(mp4()),
		},
	);
	await expect(
		page.getByRole("progressbar", { name: "Upload progress" }),
	).toBeVisible();
	await expect.poll(async () => (await videosFor(email)).length).toBe(1);
	await page.getByRole("button", { name: /^Cancel/ }).click();
	await expect(page.getByRole("progressbar")).toHaveCount(0);
	await expect(titled(page, "slow.mp4")).toHaveCount(0);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Cancelled the upload of slow.mp4.",
	);
	await expect.poll(async () => (await videosFor(email)).length).toBe(0);
	await hold.release();
	await page.reload();
	await page.waitForLoadState("networkidle");
	await expect(page.getByText("No videos yet")).toBeVisible();
});
