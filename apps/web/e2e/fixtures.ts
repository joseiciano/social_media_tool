import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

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
