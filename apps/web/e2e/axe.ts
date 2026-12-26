import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

export type Theme = "light" | "dark";

export async function expectNoSeriousAxeViolations(page: Page, theme: Theme) {
	await page.evaluate(
		(value) =>
			document.documentElement.classList.toggle("dark", value === "dark"),
		theme,
	);
	const { violations } = await new AxeBuilder({ page }).analyze();
	const blocking = violations.filter(
		(violation) =>
			violation.impact === "serious" || violation.impact === "critical",
	);
	expect(
		blocking.map((violation) => ({
			id: violation.id,
			impact: violation.impact,
			nodes: violation.nodes.map((node) => node.target.join(" ")),
		})),
		`axe violations in ${theme} theme`,
	).toEqual([]);
}
