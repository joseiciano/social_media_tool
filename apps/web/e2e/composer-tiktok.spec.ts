import { buildMp4, realWebm } from "@app/media/testing";
import type { Locator, Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	expect,
	expectSignedInAs,
	openSidebar,
	postCaptionsFor,
	postOptionsFor,
	test,
} from "./fixtures";

const THEMES: Theme[] = ["light", "dark"];
const PASSWORD = "correct horse battery";
const MUSIC_URL =
	"https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
const BRANDED_URL = "https://www.tiktok.com/legal/page/global/bc-policy/en";
const BRANDED_ERROR =
	"You need to indicate if your content promotes yourself, a third party, or both.";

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
		data: { postOptions: "default", describe: "ok" },
	});
});

async function setFaults(page: Page, data: Record<string, string>) {
	const response = await page.request.post("/__dev/fake-platform/faults", {
		data,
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

async function upload(page: Page, name: string, playable = false) {
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "My content" }).click(),
	]);
	await chooser.setFiles({
		name,
		mimeType: playable ? "video/webm" : "video/mp4",
		buffer: Buffer.from(
			playable
				? realWebm
				: buildMp4({
						width: 640,
						height: 360,
						durationSeconds: 65,
						extraBytes: 200_000,
					}),
		),
	});
	await expect(page.getByText(`Uploaded ${name}.`)).toBeVisible();
}

/** A TikTok-shaped Fake account, the video chosen and the account's section open. */
async function openTiktok(page: Page, playable = false) {
	await setFaults(page, { postOptions: "tiktok" });
	await connectFake(page, "ada");
	await upload(page, playable ? "pasta.webm" : "pasta.mp4", playable);
	await page.goto("/queue");
	await page.waitForLoadState("networkidle");
	await openSidebar(page);
	await page
		.locator("#sidebar")
		.getByRole("link", { name: "New post" })
		.click();
	const dialog = page.getByRole("dialog", { name: "New post" });
	await expect(dialog).toBeVisible();
	await dialog
		.getByRole("radio", { name: playable ? /pasta\.webm/ : /pasta\.mp4/ })
		.check({ force: true });
	await dialog.getByRole("checkbox", { name: /@ada/ }).check();
	const section = dialog.getByRole("region", { name: /@ada/ });
	await expect(section.getByText("Posting to Fake Creator")).toBeVisible();
	return {
		dialog,
		section,
		schedule: dialog.getByRole("button", { name: "Schedule" }),
		privacy: section.getByLabel("Who can watch this video"),
		disclosure: section.getByRole("switch", {
			name: /Content disclosure setting/,
		}),
		ownBrand: section.getByRole("switch", { name: /Your brand/ }),
		branded: section.getByRole("switch", { name: /Branded content/ }),
	};
}

async function axeBoth(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

async function boxOf(locator: Locator) {
	const box = await locator.boundingBox();
	if (!box) throw new Error("no box");
	return box;
}

test("Direct Post 1: the section starts with the nickname of the account that gets the post", async ({
	page,
}) => {
	const { section, privacy } = await openTiktok(page);
	const nickname = section.getByText("Posting to Fake Creator");
	await expect(nickname).toBeVisible();
	expect((await boxOf(nickname)).y).toBeLessThan((await boxOf(privacy)).y);
	await axeBoth(page);
});

test("Direct Post 2: a creator who cannot post shows TikTok's reason and Schedule stays disabled", async ({
	page,
}) => {
	await setFaults(page, { postOptions: "tiktok-blocked" });
	await connectFake(page, "ada");
	await upload(page, "pasta.mp4");
	await page.goto("/queue");
	await page.waitForLoadState("networkidle");
	await openSidebar(page);
	await page
		.locator("#sidebar")
		.getByRole("link", { name: "New post" })
		.click();
	const dialog = page.getByRole("dialog", { name: "New post" });
	await dialog
		.getByRole("radio", { name: /pasta\.mp4/ })
		.check({ force: true });
	await dialog.getByRole("checkbox", { name: /@ada/ }).check();
	const section = dialog.getByRole("region", { name: /@ada/ });
	await expect(section.getByRole("alert")).toHaveText(
		"TikTok has restricted posting for this account.",
	);
	await expect(section.getByRole("button", { name: "Try again" })).toHaveCount(
		0,
	);
	await expect(dialog.getByRole("button", { name: "Schedule" })).toBeDisabled();
	await axeBoth(page);
});

test("Direct Post 3: the notice names the longest video the account can post", async ({
	page,
}) => {
	const { section } = await openTiktok(page);
	await expect(
		section.getByText("Your TikTok account can post videos up to 3:00."),
	).toBeVisible();
});

test("Direct Post 4: the caption is the user's own text and is saved exactly as typed", async ({
	page,
}) => {
	const { dialog, section, privacy, schedule } = await openTiktok(page);
	const caption = "  Pasta night #fyp \u{1F35D}\n\nsecond line  ";
	const field = dialog.getByLabel("Caption");
	await expect(field).toHaveValue("");
	await field.fill(caption);
	await privacy.selectOption("PUBLIC_TO_EVERYONE");
	await expect(section.getByRole("alert")).toHaveCount(0);
	await expect(schedule).toBeEnabled();
	await schedule.click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Scheduled 1 post.",
	);
	expect(await postCaptionsFor(email)).toEqual([{ handle: "@ada", caption }]);
});

test("Direct Post 5: the privacy choice starts empty and offers only the account's values", async ({
	page,
}) => {
	const { section, privacy, schedule, dialog } = await openTiktok(page);
	await expect(privacy).toHaveValue("");
	await expect(privacy).toHaveAttribute("aria-required", "true");
	await expect(
		section.getByRole("option", { name: "Select", exact: true }),
	).toBeDisabled();
	const options = await section
		.getByLabel("Who can watch this video")
		.locator("option:not([disabled])")
		.allTextContents();
	expect(options).toEqual(["Everyone", "Friends", "Only me"]);
	await expect(schedule).toBeDisabled();
	await expect(
		dialog.getByText(/Fix \d+ problems? to schedule\./),
	).toBeVisible();
	await privacy.selectOption("MUTUAL_FOLLOW_FRIENDS");
	await expect(schedule).toBeEnabled();
	await axeBoth(page);
});

test("Direct Post 6: comments, Duet and Stitch start off, and Duet stays off and disabled with its reason", async ({
	page,
}) => {
	const { section } = await openTiktok(page);
	const comments = section.getByRole("switch", { name: /Allow comments/ });
	const duet = section.getByRole("switch", { name: /Allow Duet/ });
	const stitch = section.getByRole("switch", { name: /Allow Stitch/ });
	for (const toggle of [comments, duet, stitch]) {
		await expect(toggle).not.toBeChecked();
	}
	await expect(duet).toBeDisabled();
	await expect(
		section.getByText("Turned off in your TikTok settings."),
	).toBeVisible();
	await expect(comments).toBeEnabled();
	await expect(stitch).toBeEnabled();
	await comments.check({ force: true });
	await expect(comments).toBeChecked();
	await axeBoth(page);
});

test("Direct Post 7: the disclosure starts off, and when on needs Your brand or Branded content", async ({
	page,
}) => {
	const { section, privacy, schedule, disclosure, ownBrand, branded } =
		await openTiktok(page);
	await privacy.selectOption("PUBLIC_TO_EVERYONE");
	await expect(disclosure).not.toBeChecked();
	await expect(ownBrand).toHaveCount(0);
	await expect(branded).toHaveCount(0);
	await expect(schedule).toBeEnabled();

	await disclosure.check({ force: true });
	await expect(ownBrand).not.toBeChecked();
	await expect(branded).not.toBeChecked();
	await expect(section.getByRole("alert")).toHaveText(BRANDED_ERROR);
	await expect(schedule).toBeDisabled();
	await axeBoth(page);

	await ownBrand.check({ force: true });
	await expect(section.getByRole("alert")).toHaveCount(0);
	await expect(schedule).toBeEnabled();
	await ownBrand.uncheck({ force: true });
	await expect(section.getByRole("alert")).toHaveText(BRANDED_ERROR);
	await expect(schedule).toBeDisabled();
	await disclosure.uncheck({ force: true });
	await expect(section.getByRole("alert")).toHaveCount(0);
	await expect(schedule).toBeEnabled();
});

test("Direct Post 8: Only me is disabled with its reason while Branded content is on, and the first state returns when all is off", async ({
	page,
}) => {
	const { dialog, section, privacy, schedule, disclosure, branded } =
		await openTiktok(page);
	const onlyMe = section.getByRole("option", { name: /^Only me/ });
	await expect(onlyMe).toBeEnabled();
	await privacy.selectOption("SELF_ONLY");
	await disclosure.check({ force: true });
	await branded.check({ force: true });
	await expect(section.getByRole("alert")).toContainText(
		"Branded content cannot be private.",
	);
	await expect(schedule).toBeDisabled();
	await privacy.selectOption("PUBLIC_TO_EVERYONE");
	await expect(
		section.getByRole("option", {
			name: /Only me .*Branded content cannot be private\./,
		}),
	).toBeDisabled();
	await expect(schedule).toBeEnabled();
	await expect(
		dialog.getByRole("link", { name: "Branded Content Policy" }),
	).toHaveAttribute("href", BRANDED_URL);
	await axeBoth(page);

	await branded.uncheck({ force: true });
	await disclosure.uncheck({ force: true });
	await expect(section.getByRole("alert")).toHaveCount(0);
	await expect(
		section.getByRole("option", { name: "Only me", exact: true }),
	).toBeEnabled();
	await expect(
		dialog.getByRole("link", { name: "Branded Content Policy" }),
	).toHaveCount(0);
});

test("Direct Post 9: the consent text with its links sits directly above Schedule and names the Branded Content Policy only for branded content", async ({
	page,
}) => {
	const { dialog, schedule, privacy, disclosure, branded } =
		await openTiktok(page);
	await privacy.selectOption("PUBLIC_TO_EVERYONE");
	const notices = dialog.getByRole("region", { name: /@ada notices/ });
	await expect(notices).toContainText("By posting, you agree to TikTok's");
	await expect(
		notices.getByRole("link", { name: "Music Usage Confirmation" }),
	).toHaveAttribute("href", MUSIC_URL);
	await expect(
		notices.getByRole("link", { name: "Branded Content Policy" }),
	).toHaveCount(0);
	const above = await boxOf(notices);
	const button = await boxOf(schedule);
	expect(above.y + above.height).toBeLessThanOrEqual(button.y);
	expect(button.y - (above.y + above.height)).toBeLessThan(120);

	await disclosure.check({ force: true });
	await branded.check({ force: true });
	await expect(
		notices.getByRole("link", { name: "Branded Content Policy" }),
	).toHaveAttribute("href", BRANDED_URL);
	await expect(
		notices.getByRole("link", { name: "Music Usage Confirmation" }),
	).toHaveAttribute("href", MUSIC_URL);
	await expect(notices.getByRole("link")).toHaveCount(2);
	await axeBoth(page);
});

test("Direct Post 10: a preview of the chosen video is shown and the tool adds nothing to it", async ({
	page,
}) => {
	const { dialog } = await openTiktok(page, true);
	const video = dialog.locator("video");
	await expect(video).toBeVisible();
	await expect(video).toHaveAttribute("src", /^\/files\/videos\//);
	await expect(
		dialog.getByRole("button", { name: "Play pasta.webm" }),
	).toBeVisible();
	await axeBoth(page);
	await expect(dialog.getByText(/watermark/i)).toHaveCount(0);
});

test("Direct Post 11: no post exists until the user presses Schedule with the consent text on screen", async ({
	page,
}) => {
	const { dialog, schedule, privacy } = await openTiktok(page);
	await dialog.getByLabel("Caption").fill("Wait for me");
	await privacy.selectOption("PUBLIC_TO_EVERYONE");
	await expect(
		dialog.getByRole("region", { name: /@ada notices/ }),
	).toBeVisible();
	await expect(schedule).toBeEnabled();
	expect(await postOptionsFor(email)).toEqual([]);
	await schedule.click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Scheduled 1 post.",
	);
	const stored = await postOptionsFor(email);
	expect(stored).toHaveLength(1);
	expect(stored[0]?.options).toMatchObject({
		privacy: "PUBLIC_TO_EVERYONE",
		allowComments: false,
		allowDuet: false,
		allowStitch: false,
		commercialContent: false,
	});
});

test("Direct Post 12: the notice says processing can take a few minutes", async ({
	page,
}) => {
	const { section } = await openTiktok(page);
	await expect(
		section.getByText(
			"After you publish, it may take a few minutes for your video to process and be visible on your profile.",
		),
	).toBeVisible();
});

test("Direct Post 13: the scheduled post shows in the Queue with its status", async ({
	page,
}) => {
	const { dialog, privacy, schedule } = await openTiktok(page);
	await dialog.getByLabel("Caption").fill("Pasta night");
	await privacy.selectOption("SELF_ONLY");
	await schedule.click();
	await expect(page).toHaveURL(/\/queue/);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Scheduled 1 post.",
	);
	await expect(page.getByRole("link", { name: "Pasta night" })).toBeVisible();
	await expect(page.getByText("Scheduled").first()).toBeVisible();
	await axeBoth(page);
});

test("keyboard use: the TikTok section is reachable and operable without a mouse", async ({
	page,
}) => {
	const { dialog, section, privacy, schedule, disclosure } =
		await openTiktok(page);
	await privacy.focus();
	await page.keyboard.type("Every");
	await expect(privacy).toHaveValue("PUBLIC_TO_EVERYONE");
	await page.keyboard.press("Tab");
	await expect(
		section.getByRole("switch", { name: /Allow comments/ }),
	).toBeFocused();
	await page.keyboard.press("Space");
	await expect(
		section.getByRole("switch", { name: /Allow comments/ }),
	).toBeChecked();
	await disclosure.focus();
	await page.keyboard.press("Space");
	await expect(disclosure).toBeChecked();
	await expect(schedule).toBeDisabled();
	await page.keyboard.press("Tab");
	await expect(
		section.getByRole("switch", { name: /Your brand/ }),
	).toBeFocused();
	await page.keyboard.press("Space");
	await expect(schedule).toBeEnabled();
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
});
