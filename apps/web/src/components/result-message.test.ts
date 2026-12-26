import { describe, expect, it } from "vitest";
import { describeResult } from "./result-message";

describe("describeResult for reconnect", () => {
	it("names the platform and the handle on the card after a reconnect", () => {
		expect(
			describeResult({
				result: "reconnected",
				provider: "fake",
				profileName: undefined,
				channelHandle: "@ada",
			}),
		).toEqual({ kind: "ok", text: "Reconnected Fake @ada." });
	});

	it("says who signed in and who to sign in as after a wrong account", () => {
		expect(
			describeResult({
				result: "wrong_account",
				provider: "fake",
				profileName: undefined,
				channelHandle: "@ada",
				signedInAs: "@grace",
			}),
		).toEqual({
			kind: "error",
			text: "You signed in as @grace. Sign in as @ada to reconnect this account.",
		});
	});

	it("still tells the user what to do when the signed-in handle is gone", () => {
		const message = describeResult({
			result: "wrong_account",
			provider: "fake",
			profileName: undefined,
			channelHandle: "@ada",
		});
		expect(message?.text).toBe("Sign in as @ada to reconnect this account.");
	});
});
