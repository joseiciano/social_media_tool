import { describe, expect, it } from "vitest";
import { SignInSearch, validateSignIn } from "./sign-in-input";

describe("validateSignIn", () => {
	it("accepts an email and any non-empty password", () => {
		expect(validateSignIn({ email: "a@example.test", password: "x" })).toEqual({
			ok: true,
			value: { email: "a@example.test", password: "x" },
		});
	});

	it("reports an invalid email and an empty password", () => {
		expect(validateSignIn({ email: "nope", password: "" })).toEqual({
			ok: false,
			errors: {
				email: "Enter a valid email address.",
				password: "Enter your password.",
			},
		});
	});
});

describe("SignInSearch notice", () => {
	it("keeps the fixed account-deleted key", () => {
		expect(SignInSearch.parse({ notice: "account-deleted" }).notice).toBe(
			"account-deleted",
		);
	});

	it("drops any other value instead of showing it", () => {
		expect(SignInSearch.parse({ notice: "<b>hi</b>" }).notice).toBeUndefined();
	});
});
