import { describe, expect, it } from "vitest";
import {
	ALREADY_REGISTERED_MESSAGE,
	describeSignUpError,
} from "./sign-up-errors";

describe("describeSignUpError", () => {
	it("uses the exact already-registered message", () => {
		expect(describeSignUpError({ code: "USER_ALREADY_EXISTS" })).toBe(
			"This email is already registered. Sign in instead.",
		);
		expect(ALREADY_REGISTERED_MESSAGE).toBe(
			describeSignUpError({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }),
		);
	});

	it("names the invalid email and short password errors", () => {
		expect(
			describeSignUpError({
				code: "VALIDATION_ERROR",
				message: "[body.email] Invalid email address",
			}),
		).toBe("Enter a valid email address.");
		expect(describeSignUpError({ code: "PASSWORD_TOO_SHORT" })).toBe(
			"Password must be at least 12 characters.",
		);
	});

	it("shows the rate limit message for 429", () => {
		expect(describeSignUpError({ status: 429, code: "RATE_LIMITED" })).toBe(
			"Too many attempts. Try again in a minute.",
		);
	});

	it("falls back for an unknown or missing code", () => {
		expect(describeSignUpError({})).toBe(
			"Could not create the account. Try again.",
		);
		expect(describeSignUpError({ code: "SOMETHING_ELSE" })).toBe(
			"Could not create the account. Try again.",
		);
	});
});

describe("describeSignUpError for a blocked country", () => {
	it("shows the not-available message", () => {
		expect(
			describeSignUpError({ status: 403, code: "SIGN_UP_COUNTRY_BLOCKED" }),
		).toBe("Social Media Tool is not available in your country yet.");
	});
});
