import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChannelCardData } from "../../server/channels";
import {
	cancelledPostsSentence,
	DisconnectConfirmation,
} from "./disconnect-confirmation";

const channel: ChannelCardData = {
	id: "c1",
	profileId: "p1",
	platform: "fake",
	provider: "fake",
	handle: "@ada",
	status: "active",
	statusReason: null,
	publishVia: "api",
	queuedPosts: 2,
	lastSync: "Not synced yet",
	revokes: true,
	accessExpiresAt: null,
	signInExpiresAt: null,
};

function html(overrides: Partial<ChannelCardData>, showQueuedPosts: boolean) {
	return renderToStaticMarkup(
		createElement(DisconnectConfirmation, {
			channel: { ...channel, ...overrides },
			showQueuedPosts,
			pending: false,
			error: null,
			onConfirm: () => undefined,
			onCancel: () => undefined,
		}),
	);
}

describe("DisconnectConfirmation text", () => {
	it("names the account, the post count and what stays published", () => {
		const text = html({}, true);
		expect(text).toContain("Disconnect Fake @ada?");
		expect(text).toContain("2 scheduled posts to this account are cancelled.");
		expect(text).toContain("Posts already published stay on");
		expect(text).not.toContain("remove the app");
	});

	it("leaves the count out without a queued posts source", () => {
		expect(html({}, false)).not.toContain("scheduled post");
	});

	it("adds the no-revoke line for a provider that cannot revoke", () => {
		const text = html({ revokes: false }, true);
		expect(text).toContain("We delete our copy of the sign-in.");
		expect(text).toContain("remove the app in your");
	});
});

describe("cancelledPostsSentence", () => {
	it("is left out when no scheduler reports a count", () => {
		expect(cancelledPostsSentence(0, false)).toBeNull();
		expect(cancelledPostsSentence(5, false)).toBeNull();
	});

	it("says how many posts are cancelled, in singular and plural", () => {
		expect(cancelledPostsSentence(1, true)).toBe(
			"1 scheduled post to this account is cancelled.",
		);
		expect(cancelledPostsSentence(3, true)).toBe(
			"3 scheduled posts to this account are cancelled.",
		);
		expect(cancelledPostsSentence(0, true)).toBe(
			"0 scheduled posts to this account are cancelled.",
		);
	});
});
