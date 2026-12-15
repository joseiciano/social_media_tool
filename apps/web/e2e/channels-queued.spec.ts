import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	addChannelFor,
	addPostFor,
	expect,
	expectSignedInAs,
	publishPostFor,
	test,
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
});

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

test("the card and the disconnect text count scheduled posts, not finished ones", async ({
	page,
}) => {
	await addChannelFor(email, { platform: "tiktok", handle: "@tt" });
	await addPostFor(email, {
		handle: "@tt",
		caption: "one",
		status: "scheduled",
		scheduledAt: inDays(1),
	});
	await addPostFor(email, {
		handle: "@tt",
		caption: "two",
		status: "scheduled",
		scheduledAt: inDays(2),
	});
	const done = await addPostFor(email, {
		handle: "@tt",
		caption: "three",
		status: "scheduled",
		scheduledAt: inDays(3),
	});
	await publishPostFor(done);

	await page.goto("/channels");
	await page.waitForLoadState("networkidle");
	const card = page.getByRole("button", { name: /^TikTok @tt/ });
	await expect(card).toContainText("2 queued");
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);

	await card.click();
	const panel = page.getByRole("dialog", { name: "TikTok @tt" });
	await panel.getByRole("button", { name: "Disconnect this account" }).click();
	await expect(
		panel.getByRole("heading", { name: "Disconnect TikTok @tt?" }),
	).toBeVisible();
	await expect(panel).toContainText(
		"2 scheduled posts to this account are cancelled.",
	);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
});
