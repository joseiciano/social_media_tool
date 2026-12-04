import { describe, expect, it } from "vitest";
import { describeSignInError } from "./sign-in-errors";

describe("describeSignInError", () => {
	it("shows the credential message only for a credential error", () => {
		expect(describeSignInError({ status: 401 })).toBe(
			"Incorrect email or password.",
		);
	});

	it("shows the rate limit message for 429", () => {
		expect(describeSignInError({ status: 429 })).toBe(
			"Too many attempts. Try again in a minute.",
		);
	});

	it("shows the retry message for other 4xx errors", () => {
		expect(describeSignInError({ status: 400 })).toBe(
			"Something went wrong. Try again.",
		);
		expect(describeSignInError({ status: 403 })).toBe(
			"Something went wrong. Try again.",
		);
	});

	it("tells the user the account is being deleted for a 403 with the pending code", () => {
		expect(
			describeSignInError({ status: 403, code: "ACCOUNT_DELETION_PENDING" }),
		).toBe("This account is being deleted.");
	});

	it("does not show the deletion message for another 403 code", () => {
		expect(describeSignInError({ status: 403, code: "OTHER" })).toBe(
			"Something went wrong. Try again.",
		);
	});

	it("shows a retry message for a server error or a missing status", () => {
		expect(describeSignInError({ status: 503 })).toBe(
			"Something went wrong. Try again.",
		);
		expect(describeSignInError({})).toBe("Something went wrong. Try again.");
	});
});
