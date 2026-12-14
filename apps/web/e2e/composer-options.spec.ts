import { buildMp4 } from "@app/media/testing";
import type { Page } from "@playwright/test";
import { expectNoSeriousAxeViolations, type Theme } from "./axe";
import {
	expect,
	expectSignedInAs,
	openSidebar,
	postOptionsFor,
	test,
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

async function upload(page: Page, name: string, durationSeconds: number) {
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "My content" }).click(),
	]);
	await chooser.setFiles({
		name,
		mimeType: "video/mp4",
		buffer: Buffer.from(
			buildMp4({
				width: 640,
				height: 360,
				durationSeconds,
				extraBytes: 200_000,
			}),
		),
	});
	await expect(page.getByText(`Uploaded ${name}.`)).toBeVisible();
}

async function openComposer(page: Page) {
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
		.getByRole("radio", { name: /pasta\.mp4/ })
		.check({ force: true });
	return dialog;
}

function section(dialog: ReturnType<Page["getByRole"]>, handle: string) {
	return dialog.getByRole("region", { name: new RegExp(handle) });
}

test("the default Fake options show Visibility with its default and save the value", async ({
	page,
}) => {
	await connectFake(page, "ada");
	await upload(page, "pasta.mp4", 65);
	const dialog = await openComposer(page);
	await dialog.getByRole("checkbox", { name: /@ada/ }).check();
	const ada = section(dialog, "@ada");
	const visibility = ada.getByLabel("Visibility");
	await expect(visibility).toHaveValue("public");
	await visibility.selectOption("private");
	const schedule = dialog.getByRole("button", { name: "Schedule" });
	await expect(schedule).toBeEnabled();
	await schedule.click();
	await expect(page).toHaveURL(/\/queue/);
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Scheduled 1 post.",
	);
	expect(await postOptionsFor(email)).toEqual([
		{ handle: "@ada", options: { visibility: "private" } },
	]);
});

test("kitchen-sink options: required marks, disabled reasons, showWhen, errors, notices and the saved values", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await setFaults(page, { postOptions: "kitchen-sink" });
	await connectFake(page, "ada");
	await connectFake(page, "bob");
	await upload(page, "pasta.mp4", 65);
	const dialog = await openComposer(page);
	await dialog.getByRole("checkbox", { name: /@ada/ }).check();
	await dialog.getByRole("checkbox", { name: /@bob/ }).check();
	const ada = section(dialog, "@ada");
	const bob = section(dialog, "@bob");
	const schedule = dialog.getByRole("button", { name: "Schedule" });

	await expect(ada.getByLabel("Title")).toBeVisible();
	await expect(ada.getByText("(required)")).toHaveCount(2);
	await expect(ada.getByLabel("Privacy")).toHaveValue("");
	await expect(ada.getByLabel("Privacy")).toHaveAttribute(
		"aria-required",
		"true",
	);
	await expect(
		ada.getByRole("option", { name: "Select", exact: true }),
	).toBeDisabled();
	await expect(
		ada.getByRole("option", { name: /Friends .*not available yet/ }),
	).toBeDisabled();
	const duet = ada.getByRole("switch", { name: /Allow duets/ });
	await expect(duet).toBeDisabled();
	await expect(ada.getByText("Duets are off for this account.")).toBeVisible();
	await expect(
		ada.getByRole("switch", { name: /Allow comments/ }),
	).toBeChecked();
	await expect(ada.getByLabel("Brand name")).toHaveCount(0);
	await expect(schedule).toBeDisabled();
	await expect(
		dialog.getByText(/Fix \d+ problems? to schedule\./),
	).toBeVisible();

	const terms = dialog.locator("form > div[aria-live]").last();
	await expect(terms).toContainText("Fake (@ada)");
	await expect(terms).toContainText("Fake (@bob)");
	await expect(terms.getByRole("link", { name: /Fake terms/ })).toHaveCount(2);

	for (const account of [ada, bob]) {
		await account.getByLabel("Title").fill("Pasta night");
		await account.getByLabel("Privacy").selectOption("public");
	}
	await expect(schedule).toBeEnabled();

	await ada.getByLabel("Title").fill("x".repeat(101));
	await expect(ada.getByRole("alert")).toContainText(/100/);
	await expect(ada.getByLabel("Title")).toHaveAttribute("aria-invalid", "true");
	await expect(schedule).toBeDisabled();
	await ada.getByLabel("Title").fill("Pasta night");
	await expect(schedule).toBeEnabled();

	await ada.getByLabel("Privacy").selectOption("only-me");
	await ada
		.getByRole("switch", { name: /promotes a brand/ })
		.check({ force: true });
	await ada.getByLabel("Brand name").fill("Acme");
	await expect(ada.getByRole("alert")).toContainText(
		"Branded content cannot be private.",
	);
	await expect(schedule).toBeDisabled();
	await ada.getByLabel("Privacy").selectOption("public");
	await expect(ada.getByLabel("Brand name")).toBeVisible();
	await expect(ada.getByText("labelled as a paid partnership")).toBeVisible();
	await expect(
		ada.getByRole("option", {
			name: /Only me .*Branded content cannot be private/,
		}),
	).toBeDisabled();
	await expect(schedule).toBeEnabled();
	await ada
		.getByRole("switch", { name: /promotes a brand/ })
		.uncheck({ force: true });
	await expect(ada.getByLabel("Brand name")).toHaveCount(0);
	await expect(
		ada.getByRole("option", { name: "Only me", exact: true }),
	).toBeEnabled();

	await expect(schedule).toBeEnabled();
	await schedule.click();
	await expect(page.getByTestId("connect-result")).toHaveText(
		"Scheduled 2 posts.",
	);
	const stored = await postOptionsFor(email);
	expect(stored.map((row) => row.handle)).toEqual(["@ada", "@bob"]);
	for (const row of stored) {
		expect(row.options).toMatchObject({
			title: "Pasta night",
			privacy: "public",
			allowComments: true,
		});
		expect(row.options).not.toHaveProperty("brand");
	}
});

for (const [fault, message, retry] of [
	["permanent", "The Fake platform refused this request.", false],
	["retryable", "Could not load the options for @ada.", true],
	["reconnect", "Reconnect Fake (@ada) first.", false],
] as const) {
	test(`options that fail to load (${fault}) say why and block Schedule`, async ({
		page,
	}) => {
		await connectFake(page, "ada");
		await upload(page, "pasta.mp4", 65);
		const dialog = await openComposer(page);
		await setFaults(page, { describe: fault });
		await dialog.getByRole("checkbox", { name: /@ada/ }).check();
		const ada = section(dialog, "@ada");
		await expect(ada.getByRole("alert")).toHaveText(message);
		const schedule = dialog.getByRole("button", { name: "Schedule" });
		await expect(schedule).toBeDisabled();
		const again = ada.getByRole("button", { name: "Try again" });
		if (retry) {
			await again.click();
			await expect(ada.getByLabel("Visibility")).toHaveValue("public");
			await expect(schedule).toBeEnabled();
		} else {
			await expect(again).toHaveCount(0);
		}
		for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	});
}

test("keyboard use and axe in both themes with the kitchen-sink options", async ({
	page,
}) => {
	await setFaults(page, { postOptions: "kitchen-sink" });
	await connectFake(page, "ada");
	await upload(page, "pasta.mp4", 65);
	const dialog = await openComposer(page);
	await dialog.getByRole("checkbox", { name: /@ada/ }).focus();
	await page.keyboard.press("Space");
	const ada = section(dialog, "@ada");
	await expect(ada.getByLabel("Title")).toBeVisible();
	await ada.getByLabel("Title").focus();
	await page.keyboard.type("Hello");
	await page.keyboard.press("Tab");
	await expect(ada.getByLabel("Privacy")).toBeFocused();
	await page.keyboard.type("Pub");
	await expect(ada.getByLabel("Privacy")).toHaveValue("public");
	await page.keyboard.press("Tab");
	await expect(
		ada.getByRole("switch", { name: /Allow comments/ }),
	).toBeFocused();
	await page.keyboard.press("Space");
	await expect(
		ada.getByRole("switch", { name: /Allow comments/ }),
	).not.toBeChecked();
	await ada.getByLabel("Title").fill("x".repeat(101));
	await expect(ada.getByRole("alert").filter({ hasText: /100/ })).toBeVisible();
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await ada.getByLabel("Title").fill("Hello");
	await expect(ada.getByRole("alert")).toHaveCount(0);
	for (const theme of THEMES) await expectNoSeriousAxeViolations(page, theme);
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
});
