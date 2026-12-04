import { describe, expect, it, vi } from "vitest";
import {
	canSubmitDeletion,
	DELETION_START_FAILED_MESSAGE,
	deletionFailureMessage,
	PASSWORD_INCORRECT_MESSAGE,
	withTimeout,
} from "./deletion-form";

describe("canSubmitDeletion", () => {
	it("needs the exact email and a non-empty password", () => {
		expect(canSubmitDeletion("a@b.test", "a@b.test", "x")).toBe(true);
		expect(canSubmitDeletion("a@b.test", "a@b.test", "")).toBe(false);
		expect(canSubmitDeletion("a@b.tes", "a@b.test", "x")).toBe(false);
		expect(canSubmitDeletion("A@b.test", "a@b.test", "x")).toBe(false);
		expect(canSubmitDeletion(" a@b.test", "a@b.test", "x")).toBe(false);
		expect(canSubmitDeletion("", "", "x")).toBe(false);
	});
});

describe("deletionFailureMessage", () => {
	const body = (code: string) =>
		JSON.stringify({ error: { code, message: "server text" } });

	it("maps PASSWORD_INCORRECT from a thrown Response", async () => {
		const response = new Response(body("PASSWORD_INCORRECT"), { status: 400 });
		expect(await deletionFailureMessage(response)).toBe(
			PASSWORD_INCORRECT_MESSAGE,
		);
	});

	it("maps a code carried in an Error message", async () => {
		expect(
			await deletionFailureMessage(new Error(body("PASSWORD_INCORRECT"))),
		).toBe("Password is incorrect.");
	});

	it("shows the start failure text for every other failure", async () => {
		expect(
			await deletionFailureMessage(new Response(body("DELETION_START_FAILED"))),
		).toBe(DELETION_START_FAILED_MESSAGE);
		expect(await deletionFailureMessage(new Error("not json"))).toBe(
			"Account deletion could not start. Try again.",
		);
		expect(await deletionFailureMessage("boom")).toBe(
			DELETION_START_FAILED_MESSAGE,
		);
	});
});

describe("withTimeout", () => {
	it("rejects when the work never settles, and the failure text is the start-failed one", async () => {
		vi.useFakeTimers();
		try {
			const hung = withTimeout(new Promise<never>(() => {}), 30_000);
			const caught = hung.catch((error: unknown) => error);
			await vi.advanceTimersByTimeAsync(30_000);
			const error = await caught;
			expect(error).toBeInstanceOf(Error);
			expect(await deletionFailureMessage(error)).toBe(
				DELETION_START_FAILED_MESSAGE,
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("passes the result through when the work settles in time", async () => {
		expect(await withTimeout(Promise.resolve(7), 1000)).toBe(7);
	});
});
