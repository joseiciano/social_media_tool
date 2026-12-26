import { describe, expect, it } from "vitest";
import { validateSignUp } from "./sign-up-input";

describe("validateSignUp", () => {
	it("accepts a valid email and a 12 character password", () => {
		expect(
			validateSignUp({ email: "a@example.com", password: "twelve chars" }),
		).toEqual({
			ok: true,
			value: { email: "a@example.com", password: "twelve chars" },
		});
	});

	it("reports an invalid email", () => {
		expect(validateSignUp({ email: "nope", password: "twelve chars" })).toEqual(
			{ ok: false, errors: { email: "Enter a valid email address." } },
		);
	});

	it("reports a password shorter than 12 characters", () => {
		expect(
			validateSignUp({ email: "a@example.com", password: "elevenchars" }),
		).toEqual({
			ok: false,
			errors: { password: "Password must be at least 12 characters." },
		});
	});

	it("reports both errors at once", () => {
		const result = validateSignUp({ email: "", password: "" });
		expect(result.ok).toBe(false);
		if (!result.ok)
			expect(Object.keys(result.errors).sort()).toEqual(["email", "password"]);
	});
});
