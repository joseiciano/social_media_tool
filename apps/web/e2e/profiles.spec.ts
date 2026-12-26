import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	createProfileFor,
	expect,
	expectSignedInAs,
	openSidebar,
	test,
} from "./fixtures";

const PASSWORD = "correct horse battery";
const SHOTS = process.env.PROFILE_SHOTS;

async function signUp(page: Page) {
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	return email;
}

/** On a phone, a page change closes the open panel; wait for that before opening it again. */
async function settlePhonePanel(page: Page) {
	if ((page.viewportSize()?.width ?? 0) < 768) {
		await expect(page.locator("#sidebar")).toBeHidden();
	}
}

function profileList(page: Page) {
	return page.getByRole("list", { name: "Show profile" });
}

test("the list shows All profiles and My content with an emerald dot and count 0", async ({
	page,
}) => {
	await signUp(page);
	await openSidebar(page);
	const rows = profileList(page).getByRole("link");
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0)).toHaveText("All profiles");
	await expect(rows.nth(0)).toHaveAttribute("aria-current", "true");
	await expect(rows.nth(1)).toHaveText("My content0");
	await expect(rows.nth(1).locator("span").first()).toHaveClass(
		/bg-emerald-500/,
	);
});

test("selecting a profile sets the URL, highlights it and survives reload and navigation", async ({
	page,
}) => {
	const email = await signUp(page);
	const second = await createProfileFor(email, "Cooking");
	const third = await createProfileFor(email, "Travel");
	expect([second.color, third.color]).toEqual(["violet", "amber"]);
	await page.reload();
	await expectSignedInAs(page, email);
	await openSidebar(page);

	const rows = profileList(page).getByRole("link");
	await expect(rows).toHaveText([
		"All profiles",
		"My content0",
		"Cooking0",
		"Travel0",
	]);

	await profileList(page)
		.getByRole("link", { name: /Cooking/ })
		.click();
	await expect(page).toHaveURL(`/channels?profile=${second.id}`);
	await openSidebar(page);
	const cooking = profileList(page).getByRole("link", { name: /Cooking/ });
	await expect(cooking).toHaveAttribute("aria-current", "true");
	await expect(rows.nth(0)).not.toHaveAttribute("aria-current");

	await page.reload();
	await expect(page).toHaveURL(`/channels?profile=${second.id}`);
	await openSidebar(page);
	await expect(
		profileList(page).getByRole("link", { name: /Cooking/ }),
	).toHaveAttribute("aria-current", "true");

	if (SHOTS) {
		mkdirSync(SHOTS, { recursive: true });
		await page.screenshot({
			path: `${SHOTS}/profiles-${page.viewportSize()?.width}.png`,
		});
	}

	await page
		.getByRole("navigation", { name: "Main" })
		.getByRole("link", { name: "Queue" })
		.click();
	await expect(page).toHaveURL(`/queue?profile=${second.id}`);
	await settlePhonePanel(page);
	await openSidebar(page);
	await expect(
		profileList(page).getByRole("link", { name: /Cooking/ }),
	).toHaveAttribute("aria-current", "true");

	await openSidebar(page);
	await page.getByRole("button", { name: /Account menu/ }).click();
	await page.getByRole("menuitem", { name: "Settings" }).click();
	await expect(page).toHaveURL(`/settings?profile=${second.id}`);
	await settlePhonePanel(page);

	await openSidebar(page);
	await profileList(page).getByRole("link", { name: "All profiles" }).click();
	await expect(page).toHaveURL("/settings");

	for (const theme of ["light", "dark"] as Theme[]) {
		await openSidebar(page);
		await expectNoSeriousAxeViolations(page, theme);
	}
});

test("a profile in the address survives sign-in", async ({ page, context }) => {
	const email = await signUp(page);
	const second = await createProfileFor(email, "Cooking");
	await context.clearCookies();
	await page.goto(`/queue?profile=${second.id}`);
	await expect(page).toHaveURL(/\/sign-in\?redirect=/);
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page).toHaveURL(`/queue?profile=${second.id}`);
	await settlePhonePanel(page);
	await openSidebar(page);
	await expect(
		profileList(page).getByRole("link", { name: /Cooking/ }),
	).toHaveAttribute("aria-current", "true");
});

test("an unknown, foreign or malformed profile in the address falls back to all and shows no foreign data", async ({
	page,
	browser,
}) => {
	const email = await signUp(page);
	const other = await browser.newContext();
	const otherPage = await other.newPage();
	const otherEmail = await signUp(otherPage);
	const foreign = await createProfileFor(otherEmail, "Secret project");
	await other.close();

	for (const value of [foreign.id, crypto.randomUUID(), "nope"]) {
		await page.goto(`/media?profile=${value}`);
		await expectSignedInAs(page, email);
		await expect(page).toHaveURL("/media");
		await openSidebar(page);
		await expect(profileList(page).getByRole("link").first()).toHaveAttribute(
			"aria-current",
			"true",
		);
		await expect(page.locator("#sidebar")).not.toContainText("Secret project");
	}
});

/** The build gives each server function an id; read createProfile's from the server bundle the preview serves. */
function createProfileId(): string {
	const dir = "dist/server/assets";
	for (const file of readdirSync(dir)) {
		if (!file.endsWith(".js")) continue;
		const match = readFileSync(`${dir}/${file}`, "utf8").match(
			/id: "([0-9a-f]{64})",\s*name: "createProfile"/,
		);
		if (match?.[1]) return match[1];
	}
	throw new Error("createProfile server function id not found in the build");
}

/** The wire format TanStack Start reads: seroval JSON of { data: { name }, context: {} }. Plain names need no escaping. */
function serovalPayload(name: string) {
	return {
		t: {
			t: 10,
			i: 0,
			p: {
				k: ["data", "context"],
				v: [
					{ t: 10, i: 1, p: { k: ["name"], v: [{ t: 1, s: name }] }, o: 0 },
					{ t: 10, i: 2, p: { k: [], v: [] }, o: 0 },
				],
			},
			o: 0,
		},
		f: 127,
		m: [],
	};
}

test("the createProfile server function: 200 creates, duplicate 409, 41 characters 400, signed out 401", async ({
	page,
	context,
	baseURL,
}) => {
	const email = await signUp(page);
	const url = `${baseURL}/_serverFn/${createProfileId()}`;
	const headers = {
		"x-tsr-serverFn": "true",
		"content-type": "application/json",
		origin: new URL(url).origin,
	};
	const call = (name: string) =>
		context.request.post(url, { headers, data: serovalPayload(name) });

	const created = await call("Podcast");
	expect(created.status()).toBe(200);
	expect((await call("PODCAST")).status()).toBe(409);
	expect((await call("x".repeat(41))).status()).toBe(400);
	expect((await call("   ")).status()).toBe(400);

	await page.reload();
	await expectSignedInAs(page, email);
	await openSidebar(page);
	await expect(profileList(page).getByRole("link")).toHaveText([
		"All profiles",
		"My content0",
		"Podcast0",
	]);

	await context.clearCookies();
	expect((await call("Other")).status()).toBe(401);
});
