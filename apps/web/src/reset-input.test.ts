import { describe, expect, it } from "vitest";
import {
	ResetPasswordSearch,
	validateForgotPassword,
	validateNewPassword,
} from "./reset-input";

describe("reset input", () => {
	it("accepts a valid email and rejects a bad one", () => {
		expect(validateForgotPassword({ email: "a@b.test" })).toEqual({
			ok: true,
			email: "a@b.test",
		});
		expect(validateForgotPassword({ email: "nope" })).toEqual({
			ok: false,
			error: "Enter a valid email address.",
		});
	});

	it("enforces the 12 character minimum", () => {
		expect(validateNewPassword({ password: "short" })).toEqual({
			ok: false,
			error: "Password must be at least 12 characters.",
		});
		expect(validateNewPassword({ password: "twelve chars" }).ok).toBe(true);
		expect(validateNewPassword({ password: "x".repeat(129) }).ok).toBe(false);
	});

	it("parses the token and error from the link", () => {
		expect(ResetPasswordSearch.parse({ token: "abc" })).toEqual({
			token: "abc",
		});
		expect(ResetPasswordSearch.parse({ token: "x".repeat(300) })).toEqual({});
	});
});
