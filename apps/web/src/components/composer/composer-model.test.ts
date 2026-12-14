import type { PostOptionField } from "@app/connections";
import { EMPTY_OPTIONS_CHECK } from "@app/scheduler/post-options-model";
import { describe, expect, it } from "vitest";
import {
	type AccountOptionsInput,
	defaultWhen,
	instantOf,
	optionsSummary,
	scheduledMessage,
	scheduleState,
	timeProblem,
} from "./composer-model";

const at = (hour: number, minute: number) =>
	new Date(2026, 11, 14, hour, minute, 0, 0);

describe("defaultWhen", () => {
	it("takes the next whole hour that is 15 minutes or more ahead", () => {
		expect(defaultWhen(at(9, 0))).toEqual({
			date: "2026-12-14",
			time: "10:00",
		});
		expect(defaultWhen(at(9, 44))).toEqual({
			date: "2026-12-14",
			time: "10:00",
		});
		expect(defaultWhen(at(9, 45))).toEqual({
			date: "2026-12-14",
			time: "10:00",
		});
		expect(defaultWhen(at(9, 46))).toEqual({
			date: "2026-12-14",
			time: "11:00",
		});
	});

	it("crosses midnight", () => {
		expect(defaultWhen(at(23, 50))).toEqual({
			date: "2026-12-15",
			time: "01:00",
		});
	});

	it("is always at least 15 minutes ahead", () => {
		for (let minute = 0; minute < 120; minute += 7) {
			const now = at(8, 0);
			now.setMinutes(minute, 30);
			const instant = instantOf(defaultWhen(now));
			expect((instant?.getTime() ?? 0) - now.getTime()).toBeGreaterThanOrEqual(
				15 * 60 * 1000,
			);
		}
	});
});

describe("instantOf", () => {
	it("reads local inputs and rejects empty or impossible ones", () => {
		expect(instantOf({ date: "2026-12-14", time: "09:30" })?.getHours()).toBe(
			9,
		);
		expect(instantOf({ date: "", time: "09:30" })).toBeNull();
		expect(instantOf({ date: "2026-12-14", time: "" })).toBeNull();
		expect(instantOf({ date: "2026-02-31", time: "09:30" })).toBeNull();
	});
});

describe("timeProblem", () => {
	const now = at(9, 0);
	it("refuses the past, a minute or less ahead, and a year ahead", () => {
		expect(timeProblem({ date: "2026-12-13", time: "09:00" }, now)).toBe(
			"Choose a time at least a minute from now.",
		);
		expect(timeProblem({ date: "2026-12-14", time: "09:00" }, now)).toBe(
			"Choose a time at least a minute from now.",
		);
		expect(timeProblem({ date: "2027-12-14", time: "09:00" }, now)).toBe(
			"Choose a time less than a year from now.",
		);
		expect(timeProblem({ date: "", time: "" }, now)).toBe(
			"Choose a date and a time.",
		);
	});
	it("accepts a time ahead", () => {
		expect(timeProblem({ date: "2026-12-14", time: "10:00" }, now)).toBeNull();
	});
});

describe("scheduleState", () => {
	const ok = { channelId: "a", ok: true, text: "Fits" };
	const bad = { channelId: "b", ok: false, text: "No" };
	it("asks for a video and an account first", () => {
		expect(
			scheduleState({
				videoId: null,
				channelIds: ["a"],
				lines: [],
				timeProblem: null,
			}),
		).toMatchObject({
			enabled: false,
			reason: "Pick a video and at least one account.",
		});
		expect(
			scheduleState({
				videoId: "v",
				channelIds: [],
				lines: [],
				timeProblem: null,
			}).enabled,
		).toBe(false);
	});
	it("waits for the checks", () => {
		expect(
			scheduleState({
				videoId: "v",
				channelIds: ["a"],
				lines: null,
				timeProblem: null,
			}),
		).toMatchObject({ enabled: false, reason: "Checking the post." });
	});
	it("counts failing lines and a bad time", () => {
		expect(
			scheduleState({
				videoId: "v",
				channelIds: ["a", "b"],
				lines: [ok, bad],
				timeProblem: null,
			}),
		).toMatchObject({
			enabled: false,
			problems: 1,
			reason: "Fix 1 problem to schedule.",
		});
		expect(
			scheduleState({
				videoId: "v",
				channelIds: ["a", "b"],
				lines: [bad, bad],
				timeProblem: "x",
			}),
		).toMatchObject({ problems: 3, reason: "Fix 3 problems to schedule." });
	});
	it("turns on when everything is right", () => {
		expect(
			scheduleState({
				videoId: "v",
				channelIds: ["a"],
				lines: [ok],
				timeProblem: null,
			}),
		).toEqual({ enabled: true, reason: "", problems: 0 });
	});
});

describe("scheduleState with options", () => {
	const base = {
		videoId: "v",
		channelIds: ["a"],
		lines: [{ channelId: "a", ok: true, text: "Fits" }],
		timeProblem: null,
	};
	it("waits while the options load, before counting any problem", () => {
		expect(
			scheduleState({ ...base, options: { loading: true, problems: 4 } }),
		).toEqual({
			enabled: false,
			reason: "Loading the platform options.",
			problems: 0,
		});
	});
	it("adds option problems to the other problems", () => {
		expect(
			scheduleState({
				...base,
				lines: [{ channelId: "a", ok: false, text: "No" }],
				timeProblem: "x",
				options: { loading: false, problems: 2 },
			}),
		).toMatchObject({
			enabled: false,
			problems: 4,
			reason: "Fix 4 problems to schedule.",
		});
		expect(
			scheduleState({ ...base, options: { loading: false, problems: 1 } }),
		).toMatchObject({ problems: 1, reason: "Fix 1 problem to schedule." });
	});
	it("stays on when there are no option problems", () => {
		expect(
			scheduleState({ ...base, options: { loading: false, problems: 0 } })
				.enabled,
		).toBe(true);
	});
	it("still asks for a video first while options load", () => {
		expect(
			scheduleState({
				...base,
				videoId: null,
				options: { loading: true, problems: 0 },
			}).reason,
		).toBe("Pick a video and at least one account.");
	});
});

describe("optionsSummary", () => {
	const required: PostOptionField = {
		type: "text",
		id: "title",
		label: "Title",
		required: true,
	};
	const ok = (
		values: AccountOptionsInput["values"],
		check: AccountOptionsInput["check"] = EMPTY_OPTIONS_CHECK,
	): AccountOptionsInput => ({
		load: { state: "ok", fields: [required] },
		values,
		check,
	});
	it("is quiet with no accounts", () => {
		expect(optionsSummary([])).toEqual({ loading: false, problems: 0 });
	});
	it("is loading while any account's options or check are pending", () => {
		expect(
			optionsSummary([
				ok({ title: "x" }),
				{ load: null, values: {}, check: null },
			]),
		).toMatchObject({ loading: true });
		expect(optionsSummary([ok({ title: "x" }, null)])).toMatchObject({
			loading: true,
		});
	});
	it("counts one problem for each account whose options did not load", () => {
		const blocked: AccountOptionsInput = {
			load: { state: "blocked", message: "No." },
			values: {},
			check: null,
		};
		expect(
			optionsSummary([
				blocked,
				{ load: "failed", values: {}, check: null },
				{ load: { state: "retry", message: "r" }, values: {}, check: null },
				{ load: { state: "reconnect", message: "r" }, values: {}, check: null },
			]),
		).toEqual({ loading: false, problems: 4 });
	});
	it("adds the problems of every loaded account", () => {
		expect(
			optionsSummary([
				ok({}),
				ok({ title: "fine" }),
				ok({ title: "fine" }, { ...EMPTY_OPTIONS_CHECK, general: ["a", "b"] }),
			]),
		).toEqual({ loading: false, problems: 3 });
	});
	it("feeds Schedule: a missing required value turns it into one problem", () => {
		const summary = optionsSummary([ok({})]);
		expect(
			scheduleState({
				videoId: "v",
				channelIds: ["a"],
				lines: [{ channelId: "a", ok: true, text: "Fits" }],
				timeProblem: null,
				options: summary,
			}).reason,
		).toBe("Fix 1 problem to schedule.");
	});
});

describe("scheduledMessage", () => {
	it("pluralizes", () => {
		expect(scheduledMessage(1)).toBe("Scheduled 1 post.");
		expect(scheduledMessage(2)).toBe("Scheduled 2 posts.");
	});
});
