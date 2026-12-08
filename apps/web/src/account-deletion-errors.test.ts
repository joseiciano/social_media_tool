import {
	DeletionStartFailedError,
	EmailMismatchError,
	InvalidDeletionRequestError,
	PasswordIncorrectError,
} from "@app/workspace";
import { describe, expect, it } from "vitest";
import {
	accountDeletionErrorResponse,
	withAccountDeletionErrors,
} from "./account-deletion-errors";

describe("accountDeletionErrorResponse", () => {
	it.each([
		[new InvalidDeletionRequestError(), 400, "INVALID_DELETION_REQUEST"],
		[new PasswordIncorrectError(), 400, "PASSWORD_INCORRECT"],
		[new EmailMismatchError(), 400, "EMAIL_MISMATCH"],
		[new DeletionStartFailedError(), 503, "DELETION_START_FAILED"],
	])("maps %s to HTTP %i", async (error, status, code) => {
		const response = accountDeletionErrorResponse(error);
		expect(response?.status).toBe(status);
		expect(await response?.json()).toEqual({
			error: { code, message: error.message },
		});
	});

	it("leaves other errors alone", () => {
		expect(accountDeletionErrorResponse(new Error("boom"))).toBeNull();
	});
});

describe("withAccountDeletionErrors", () => {
	it("throws the mapped Response for a deletion error and rethrows others", async () => {
		const thrown = await withAccountDeletionErrors(() =>
			Promise.reject(new PasswordIncorrectError()),
		).catch((error: unknown) => error);
		expect(thrown).toBeInstanceOf(Response);
		expect((thrown as Response).status).toBe(400);

		const other = new Error("boom");
		await expect(
			withAccountDeletionErrors(() => Promise.reject(other)),
		).rejects.toBe(other);
	});
});
