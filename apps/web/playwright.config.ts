import { defineConfig } from "@playwright/test";

const PORT = 4173;
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
	testDir: "./e2e",
	workers: 1,
	retries: 0,
	forbidOnly: Boolean(process.env.CI),
	reporter: process.env.CI ? [["github"], ["list"]] : "list",
	use: { baseURL },
	projects: [
		{
			name: "mobile-390",
			use: { viewport: { width: 390, height: 844 } },
		},
		{
			name: "desktop-1280",
			use: { viewport: { width: 1280, height: 800 } },
		},
	],
	webServer: {
		command: `pnpm build && pnpm preview --port ${PORT} --strictPort`,
		url: baseURL,
		timeout: 180_000,
		reuseExistingServer: !process.env.CI,
	},
});
