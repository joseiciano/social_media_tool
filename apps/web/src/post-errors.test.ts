import {
	PostChangedError,
	PostNotCancellableError,
	RescheduleTimeError,
	RetryRefusedError,
} from "@app/scheduler";
import { describe, expect, it } from "vitest";
import { postActionErrorResponse, withPostActionErrors } from "./post-errors";

describe("postActionErrorResponse", () => {
	it.each([
		[
			new PostNotCancellableError(),
			409,
			"POST_NOT_CANCELLABLE",
			"This post is already publishing. It cannot be cancelled.",
		],
		[
			new PostChangedError(),
			409,
			"POST_CHANGED",
			"This post changed. Reload the Queue.",
		],
		[
			new RescheduleTimeError("time_too_soon"),
			400,
			"TIME_TOO_SOON",
			"Choose a time at least a minute from now.",
		],
		[
			new RescheduleTimeError("time_too_far"),
			400,
			"TIME_TOO_FAR",
			"Choose a time less than a year from now.",
		],
		[
			new RetryRefusedError("confirmation_required", "Confirm first."),
			409,
			"CONFIRMATION_REQUIRED",
			"Confirm first.",
		],
		[
			new RetryRefusedError("reconnect_needed", "Reconnect Fake (@a) first."),
			409,
			"RECONNECT_NEEDED",
			"Reconnect Fake (@a) first.",
		],
		[
			new RetryRefusedError(
				"video_missing",
				"The video is no longer in the library.",
			),
			409,
			"VIDEO_MISSING",
			"The video is no longer in the library.",
		],
		[
			new RetryRefusedError("check_failed", "Caption too long."),
			422,
			"CHECK_FAILED",
			"Caption too long.",
		],
	])("maps %s to HTTP %i", async (error, status, code, message) => {
		const response = postActionErrorResponse(error);
		expect(response?.status).toBe(status);
		expect(await response?.json()).toEqual({ error: { code, message } });
	});

	it("leaves other errors alone", () => {
		expect(postActionErrorResponse(new Error("boom"))).toBeNull();
	});
});

describe("withPostActionErrors", () => {
	it("throws the mapped Response for a refusal and rethrows others", async () => {
		const thrown = await withPostActionErrors(() =>
			Promise.reject(new PostChangedError()),
		).catch((e: unknown) => e);
		expect(thrown).toBeInstanceOf(Response);
		expect((thrown as Response).status).toBe(409);
		await expect(
			withPostActionErrors(() => Promise.reject(new Error("boom"))),
		).rejects.toThrow("boom");
		await expect(withPostActionErrors(() => Promise.resolve(1))).resolves.toBe(
			1,
		);
	});
});
