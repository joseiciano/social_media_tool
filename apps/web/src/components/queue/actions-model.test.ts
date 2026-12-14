import { describe, expect, it } from "vitest";
import { timeProblem } from "../composer/composer-model";
import {
	actionsOf,
	CANCELLED_LINE,
	CONFIRM_LINE,
	movedLine,
	PUBLISHING_LINE,
	startingWhen,
} from "./actions-model";

describe("actionsOf", () => {
	it("offers the buttons on a scheduled post and the refusal line on a publishing one", () => {
		expect(actionsOf("scheduled")).toBe("buttons");
		expect(actionsOf("publishing")).toBe("publishing");
		for (const status of ["published", "failed", "cancelled"] as const) {
			expect(actionsOf(status)).toBeNull();
		}
	});

	it("uses the sentences of the ticket", () => {
		expect(PUBLISHING_LINE).toBe(
			"This post is already publishing. It cannot be cancelled.",
		);
		expect(CONFIRM_LINE).toBe("Cancel this post? It will not be published.");
		expect(CANCELLED_LINE).toBe("Post cancelled. It will not be published.");
	});
});

describe("reschedule time", () => {
	it("starts at the post's own time in the browser's zone", () => {
		const iso = new Date(2026, 11, 20, 9, 5).toISOString();
		expect(startingWhen(iso)).toEqual({ date: "2026-12-20", time: "09:05" });
	});

	it("shares the composer's bounds: a minute to 364 days", () => {
		const now = new Date(2026, 11, 14, 12, 0);
		expect(timeProblem({ date: "2026-12-14", time: "12:00" }, now)).toBe(
			"Choose a time at least a minute from now.",
		);
		expect(timeProblem({ date: "2026-12-14", time: "12:05" }, now)).toBeNull();
		expect(timeProblem({ date: "2027-12-20", time: "12:00" }, now)).toBe(
			"Choose a time less than a year from now.",
		);
		expect(timeProblem({ date: "", time: "" }, now)).toBe(
			"Choose a date and a time.",
		);
	});

	it("names the new time in the moved line", () => {
		expect(movedLine(new Date(2026, 11, 20, 15, 30).toISOString())).toBe(
			"Post moved to Sun, Dec 20, 3:30 PM.",
		);
	});
});
