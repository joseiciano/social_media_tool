import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NEON_RESTORE_WINDOW } from "./effective-dates";
import { PRIVACY_SECTIONS, PrivacyPolicy } from "./privacy-policy";
import { TERMS_SECTIONS, TermsOfService } from "./terms-of-service";

const legal = {
	operatorName: "Test Operator Ltd",
	contactEmail: "legal@example.test",
};

function headingsOf(html: string): string[] {
	return [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) =>
		(match[1] ?? "").replace(/<!-- -->/g, ""),
	);
}

describe("Privacy Policy", () => {
	const html = renderToStaticMarkup(createElement(PrivacyPolicy, legal));

	it("has the 11 sections in order", () => {
		expect(PRIVACY_SECTIONS).toHaveLength(11);
		expect(headingsOf(html)).toEqual(
			PRIVACY_SECTIONS.map((s, i) => `${i + 1}. ${s.heading}`),
		);
	});

	it("shows the operator name, the contact email and the effective date", () => {
		expect(html).toContain("Test Operator Ltd");
		expect(html).toContain('href="mailto:legal@example.test"');
		expect(html).toMatch(/Effective [A-Z][a-z]+ \d{1,2}, \d{4}/);
	});

	it("states the facts the code relies on", () => {
		expect(html).toContain("AES-256-GCM");
		expect(html).toContain("IP address");
		expect(html).toContain("user agent");
		expect(html).toContain("not offered in the EU, the EEA or the UK");
		expect(html).toContain("under 13");
		expect(html).toContain("https://www.youtube.com/t/terms");
		expect(html).toContain("https://policies.google.com/privacy");
		expect(html).toContain("Limited Use");
	});

	it("shows the restore window text", () => {
		expect(html).toContain(NEON_RESTORE_WINDOW);
	});
});

describe("Terms of Service", () => {
	const html = renderToStaticMarkup(createElement(TermsOfService, legal));

	it("has the 10 sections in order", () => {
		expect(TERMS_SECTIONS).toHaveLength(10);
		expect(headingsOf(html)).toEqual(
			TERMS_SECTIONS.map((s, i) => `${i + 1}. ${s.heading}`),
		);
	});

	it("shows the operator name and the contact email", () => {
		expect(html).toContain("Test Operator Ltd");
		expect(html).toContain('href="mailto:legal@example.test"');
	});

	it("names Illinois law and courts, with no arbitration or class-action waiver", () => {
		expect(html).toContain("laws of the State of Illinois");
		expect(html).toContain("state or federal courts located in Illinois");
		expect(html.toLowerCase()).not.toContain("arbitrat");
		expect(html.toLowerCase()).not.toContain("class action");
	});

	it("carries the YouTube Terms sentence", () => {
		expect(html).toContain(
			"By connecting a YouTube account, you agree to be bound by the",
		);
	});
});
