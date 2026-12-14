import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addLinkNoteFor,
	createProfileFor,
	deletePublicLinks,
	expect,
	expectSignedInAs,
	test,
} from "./fixtures";

const OWNER = "e2e-note";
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
	await createProfileFor(email, "Cooking");
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
});

async function upload(page: Page, name: string, durationSeconds: number) {
	const bytes = buildMp4({
		width: 640,
		height: 360,
		durationSeconds,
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
	return page.getByRole("listitem").filter({ hasText: name });
}

async function axeBothThemes(page: Page) {
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
}

test("a video with a link shows the note with its label and end time, and the note goes with the link", async ({
	page,
}) => {
	const card = await upload(page, "clip.mp4", 12);
	await expect(card.getByTestId("link-note")).toHaveCount(0);
	await addLinkNoteFor(email, OWNER, "Friday launch post");
	await page.reload();
	await page.waitForLoadState("networkidle");
	const note = page
		.getByRole("listitem")
		.filter({ hasText: "clip.mp4" })
		.getByTestId("link-note");
	await expect(note).toContainText(
		"Temporary public link active for Friday launch post. Deleted after the post goes out.",
	);
	await expect(note).toContainText(/At the latest .+\d.*\./);
	await axeBothThemes(page);
	await deletePublicLinks(OWNER);
	await page.reload();
	await page.waitForLoadState("networkidle");
	await expect(
		page.getByRole("listitem").filter({ hasText: "clip.mp4" }),
	).toBeVisible();
	await expect(page.getByTestId("link-note")).toHaveCount(0);
	await axeBothThemes(page);
});
