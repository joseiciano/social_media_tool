import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "@app/connections";
import { describe, expect, it } from "vitest";
import { outcomeOf } from "./outcome";
import { VIDEO_MISSING_MESSAGE } from "./video-proxy";

const context = { platformName: "Instagram", handle: "@brand" };

describe("outcomeOf", () => {
	it("keeps a PermanentError's user message and drops the vendor message", () => {
		const out = outcomeOf(
			new PermanentError({
				message: "vendor body secret-zz",
				userMessage: "The video is too long.",
			}),
			context,
		);
		expect(out).toEqual({
			errorKind: "permanent",
			errorMessage: "The video is too long.",
			reconnect: false,
		});
	});

	it("reads the missing-video message as video_missing", () => {
		const out = outcomeOf(
			new PermanentError({ message: "x", userMessage: VIDEO_MISSING_MESSAGE }),
			context,
		);
		expect(out.errorKind).toBe("video_missing");
		expect(out.errorMessage).toBe("The video is no longer in the library.");
	});

	it("names the account for a rejected sign-in and asks for the credential mark", () => {
		expect(
			outcomeOf(new ReconnectNeededError({ message: "x" }), context),
		).toEqual({
			errorKind: "reconnect_needed",
			errorMessage:
				"Sign-in expired. Reconnect Instagram (@brand), then retry.",
			reconnect: true,
		});
	});

	it("tells the user to check the platform for an unknown outcome", () => {
		expect(
			outcomeOf(new UnknownOutcomeError({ message: "x" }), context),
		).toMatchObject({
			errorKind: "unknown_outcome",
			errorMessage:
				"We do not know if this post was published. Check Instagram before you retry.",
		});
	});

	it("reads a RetryableError after the long waits as busy, and an untyped error as stopped", () => {
		expect(outcomeOf(new RetryableError({ message: "x" }), context)).toEqual({
			errorKind: "stopped",
			errorMessage:
				"Instagram was busy for too long. Check Instagram, then retry.",
			reconnect: false,
		});
		expect(outcomeOf(new Error("socket reset"), context)).toEqual({
			errorKind: "stopped",
			errorMessage:
				"Publishing stopped after several tries. Instagram may or may not have the post. Check Instagram, then retry.",
			reconnect: false,
		});
	});
});
