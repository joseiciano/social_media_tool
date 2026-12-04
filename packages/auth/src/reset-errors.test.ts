import { describe, expect, it } from "vitest";
import { describeResetError } from "./reset-errors";

describe("describeResetError", () => {
	it.each([
		[{ status: 429 }, "Too many attempts. Try again in a minute."],
		[
			{ status: 400, code: "RESET_PASSWORD_DISABLED" },
			"Password reset is not available.",
		],
		[
			{ status: 400, code: "INVALID_TOKEN" },
			"This reset link is invalid or has expired. Request a new one.",
		],
		[
			{ status: 400, code: "PASSWORD_TOO_SHORT" },
			"Password must be at least 12 characters.",
		],
		[
			{ status: 400, code: "PASSWORD_TOO_LONG" },
			"Password must be at most 128 characters.",
		],
		[{ status: 500 }, "Something went wrong. Try again."],
		[{}, "Something went wrong. Try again."],
	])("maps %j", (error, message) => {
		expect(describeResetError(error)).toBe(message);
	});
});
