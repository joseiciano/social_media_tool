import { describe, expect, it } from "vitest";
import {
	classifyError,
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "./errors";

describe("typed errors", () => {
	it("RetryableError keeps retryAfterSeconds and cause", () => {
		const cause = new Error("boom");
		const error = new RetryableError(
			{ message: "slow down", retryAfterSeconds: 90 },
			{ cause },
		);
		expect(error).toBeInstanceOf(Error);
		expect(error.retryAfterSeconds).toBe(90);
		expect(error.cause).toBe(cause);
		expect(
			new RetryableError({ message: "x" }).retryAfterSeconds,
		).toBeUndefined();
	});

	it("PermanentError keeps the user message", () => {
		const error = new PermanentError({
			message: "vendor 422",
			userMessage: "Caption too long.",
		});
		expect(error.userMessage).toBe("Caption too long.");
		expect(error.message).toBe("vendor 422");
	});

	it("each class has its own name and is detected as typed", () => {
		const errors = [
			new RetryableError({ message: "a" }),
			new PermanentError({ message: "a", userMessage: "b" }),
			new ReconnectNeededError({ message: "a" }),
			new UnknownOutcomeError({ message: "a" }),
		];
		expect(errors.map((e) => e.name)).toEqual([
			"RetryableError",
			"PermanentError",
			"ReconnectNeededError",
			"UnknownOutcomeError",
		]);
		expect(errors.every(isTypedError)).toBe(true);
		expect(isTypedError(new Error("x"))).toBe(false);
		expect(isTypedError("x")).toBe(false);
	});
});

describe("classifyError", () => {
	it("maps an unknown error to RetryableError for reads", () => {
		const cause = new TypeError("fetch failed");
		const mapped = classifyError(cause, { creates: false });
		expect(mapped).toBeInstanceOf(RetryableError);
		expect(mapped.cause).toBe(cause);
	});

	it("maps an unknown error to UnknownOutcomeError for creates", () => {
		const cause = new TypeError("fetch failed");
		const mapped = classifyError(cause, { creates: true });
		expect(mapped).toBeInstanceOf(UnknownOutcomeError);
		expect(mapped.cause).toBe(cause);
	});

	it("maps a thrown non-error value too", () => {
		expect(classifyError("oops", { creates: true })).toBeInstanceOf(
			UnknownOutcomeError,
		);
		expect(classifyError(undefined, { creates: false })).toBeInstanceOf(
			RetryableError,
		);
	});

	it("passes a typed error through unchanged in both modes", () => {
		const permanent = new PermanentError({ message: "m", userMessage: "u" });
		expect(classifyError(permanent, { creates: true })).toBe(permanent);
		const reconnect = new ReconnectNeededError({ message: "m" });
		expect(classifyError(reconnect, { creates: false })).toBe(reconnect);
	});

	it("does not copy the original message into the typed error", () => {
		const mapped = classifyError(new Error("token=abc123"), { creates: false });
		expect(mapped.message).not.toContain("abc123");
	});
});
