import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({ wrangler: { configPath: "./apps/jobs/wrangler.jsonc" } }),
	],
	test: { include: ["apps/jobs/test/**/*.test.ts"] },
});
