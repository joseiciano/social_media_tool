import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChannelCardData } from "../../server/channels";
import { AttentionBanner } from "./attention-banner";

const channel: ChannelCardData = {
	id: "c1",
	profileId: "p1",
	platform: "fake",
	provider: "fake",
	handle: "@ada",
	status: "active",
	statusReason: null,
	publishVia: "api",
	queuedPosts: 0,
	lastSync: "Not synced yet",
	revokes: true,
	accessExpiresAt: null,
	signInExpiresAt: null,
};

const html = (channels: ChannelCardData[]) =>
	renderToStaticMarkup(createElement(AttentionBanner, { channels }));

describe("AttentionBanner", () => {
	it("shows the expiry line with the date in a time element and a Reconnect button", () => {
		const text = html([
			{ ...channel, signInExpiresAt: "2026-12-15T12:00:00.000Z" },
		]);
		expect(text).toContain("1 account needs attention.");
		expect(text).toContain("Fake @ada: sign-in expires on ");
		expect(text).toContain('<time dateTime="2026-12-15T12:00:00.000Z">');
		expect(text).toContain("Dec 15, 2026");
		expect(text).toContain('aria-label="Reconnect Fake @ada"');
	});

	it("keeps the reason line for an account that needs a new sign-in", () => {
		const text = html([
			{
				...channel,
				status: "reconnect_needed",
				statusReason: "access removed",
			},
		]);
		expect(text).toContain("Fake @ada: access removed.");
		expect(text).not.toContain("sign-in expires on");
	});

	it("shows nothing without accounts", () => {
		expect(html([])).toBe("");
	});
});
