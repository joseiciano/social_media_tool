import {
	DuplicateProfileNameError,
	InvalidProfileNameError,
	ProfileNotFoundError,
} from "@app/workspace";
import { describe, expect, it } from "vitest";
import { profileErrorResponse, withProfileErrors } from "./profile-errors";

describe("profileErrorResponse", () => {
	it.each([
		[new InvalidProfileNameError(), 400, "INVALID_PROFILE_NAME"],
		[new DuplicateProfileNameError(), 409, "DUPLICATE_PROFILE_NAME"],
		[new ProfileNotFoundError(), 404, "PROFILE_NOT_FOUND"],
	])("maps %s to HTTP %i", async (error, status, code) => {
		const response = profileErrorResponse(error);
		expect(response?.status).toBe(status);
		expect(await response?.json()).toEqual({
			error: { code, message: error.message },
		});
	});

	it("leaves other errors alone", () => {
		expect(profileErrorResponse(new Error("boom"))).toBeNull();
	});
});

describe("withProfileErrors", () => {
	it("throws the mapped Response for a domain error and rethrows others", async () => {
		const thrown = await withProfileErrors(() =>
			Promise.reject(new ProfileNotFoundError()),
		).catch((e: unknown) => e);
		expect(thrown).toBeInstanceOf(Response);
		expect((thrown as Response).status).toBe(404);
		await expect(
			withProfileErrors(() => Promise.reject(new Error("boom"))),
		).rejects.toThrow("boom");
		await expect(withProfileErrors(() => Promise.resolve(1))).resolves.toBe(1);
	});
});
