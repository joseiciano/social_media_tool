// Usage: node shots.cjs <base url> <evidence dir> <prefix> <path>...
// Full-page screenshots at 390 and 1280 wide, light and dark, through Playwright (headless Chrome cannot go below ~500 wide).
const path = require("node:path");
const { createRequire } = require("node:module");

const root = path.resolve(__dirname, "../../../..");
const { chromium } = createRequire(path.join(root, "apps/web/package.json"))(
	"@playwright/test",
);

async function main() {
	const [base, dir, prefix, ...pages] = process.argv.slice(2);
	const browser = await chromium.launch();
	try {
		for (const page of pages) {
			for (const width of [390, 1280]) {
				for (const scheme of ["light", "dark"]) {
					const context = await browser.newContext({
						viewport: { width, height: 800 },
						colorScheme: scheme,
					});
					const tab = await context.newPage();
					await tab.goto(`${base}/${page}`, { waitUntil: "networkidle" });
					const name = `${prefix}-${page.split("?")[0] || "root"}-${width}-${scheme}.png`;
					await tab.screenshot({ path: path.join(dir, name), fullPage: true });
					const overflow = await tab.evaluate(
						() =>
							document.documentElement.scrollWidth -
							document.documentElement.clientWidth,
					);
					if (overflow > 0) {
						throw new Error(`/${page} scrolls sideways at ${width}px`);
					}
					await context.close();
				}
			}
		}
	} finally {
		await browser.close();
	}
}

main().catch((error) => {
	console.error(error.message);
	process.exit(1);
});
