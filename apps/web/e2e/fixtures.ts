import { getDb, withStepDb } from "@app/db";
import { createProfile } from "@app/workspace";
import { test as base, expect, type Page } from "@playwright/test";

export { expect };

const WINDOW_MS = 60_000;
const MIN_SAFE_MS = 10_000;

function uniqueIp(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(3));
	return `10.${bytes.join(".")}`;
}

/** Every test sends its own `CF-Connecting-IP`, so no test shares an IP rate limit with another. */
export const test = base.extend({
	extraHTTPHeaders: async ({ extraHTTPHeaders }, use) => {
		await use({ ...extraHTTPHeaders, "CF-Connecting-IP": uniqueIp() });
	},
});

/** Miniflare counts in fixed windows that start on each whole minute. Start a burst with 10 s or more left. */
export async function startBurstInFreshWindow(): Promise<void> {
	const left = WINDOW_MS - (Date.now() % WINDOW_MS);
	if (left < MIN_SAFE_MS) {
		await new Promise((resolve) => setTimeout(resolve, left + 100));
	}
}

/** The signed-in shell shows the account email. The sidebar is hidden on phones until the menu opens, so read its text. */
export async function expectSignedInAs(
	page: Page,
	email: string,
): Promise<void> {
	await expect(page.locator("nav[aria-label=Main]")).toBeAttached();
	await expect(page.locator("#sidebar")).toContainText(email);
}

/** Opens the phone menu when the top bar shows it. Does nothing at 768px and wider. */
export async function openSidebar(page: Page): Promise<void> {
	const menu = page.getByRole("button", { name: "Menu", exact: true });
	if (
		(await menu.isVisible()) &&
		(await menu.getAttribute("aria-expanded")) === "false"
	) {
		await menu.click();
	}
}

export async function signOutFromMenu(page: Page): Promise<void> {
	await openSidebar(page);
	await page.getByRole("button", { name: /Account menu/ }).click();
	await page.getByRole("menuitem", { name: "Sign out" }).click();
}

const dbConfig = {
	connectionString:
		process.env.DATABASE_URL ??
		"postgres://postgres:postgres@postgres:5432/app?sslmode=disable",
	wsProxy: process.env.DB_WS_PROXY ?? "localhost:54321/v1",
};

/** Create a profile in the workspace of the user with this email, through the same domain function the createProfile server function calls. */
export async function createProfileFor(
	email: string,
	name: string,
): Promise<{ id: string; name: string; color: string }> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT w.id FROM workspace w JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1`,
			[email],
		);
		const workspaceId = result.rows[0]?.id;
		if (typeof workspaceId !== "string") {
			throw new Error(`No workspace for ${email}`);
		}
		return createProfile(workspaceId, { name });
	});
}

/** The ids of the only channel in the workspace of the user with this email: the Fake faults route needs the credential id. */
export async function onlyChannelFor(
	email: string,
): Promise<{ channelId: string; credentialId: string }> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT c.id, c.credential_id
			FROM channel c
			JOIN workspace w ON w.id = c.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1`,
			[email],
		);
		const row = result.rows[0];
		if (
			result.rows.length !== 1 ||
			typeof row?.id !== "string" ||
			typeof row?.credential_id !== "string"
		) {
			throw new Error(`Expected one channel for ${email}`);
		}
		return { channelId: row.id, credentialId: row.credential_id };
	});
}
