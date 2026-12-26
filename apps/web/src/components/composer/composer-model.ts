import {
	type OptionValues,
	optionProblems,
	type PostOptionsCheck,
	type PostOptionsLoad,
} from "@app/scheduler/post-options-model";
import { MAX_LEAD_MS, MIN_LEAD_MS } from "@app/scheduler/schedule-window";

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export type When = { date: string; time: string };

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

/** A local date and time as the inputs hold them: "2026-12-14" and "09:00". */
export function whenOf(date: Date): When {
	return {
		date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
		time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
	};
}

/** The next whole hour (browser time zone) that is at least 15 minutes after `now`. */
export function defaultWhen(now: Date): When {
	const next = new Date(now.getTime() + FIFTEEN_MINUTES_MS);
	if (
		next.getMinutes() !== 0 ||
		next.getSeconds() !== 0 ||
		next.getMilliseconds() !== 0
	) {
		next.setHours(next.getHours() + 1, 0, 0, 0);
	}
	return whenOf(next);
}

/** The instant the date and time inputs name in the browser's zone, or null when either is empty or invalid. */
export function instantOf(when: When): Date | null {
	const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(when.date);
	const time = /^(\d{2}):(\d{2})$/.exec(when.time);
	if (!date || !time) return null;
	const [year, month, day] = [
		Number(date[1]),
		Number(date[2]),
		Number(date[3]),
	];
	const [hour, minute] = [Number(time[1]), Number(time[2])];
	const instant = new Date(year, month - 1, day, hour, minute, 0, 0);
	if (
		instant.getFullYear() !== year ||
		instant.getMonth() !== month - 1 ||
		instant.getDate() !== day ||
		instant.getHours() !== hour ||
		instant.getMinutes() !== minute
	) {
		return null;
	}
	return instant;
}

/** The sentence for a time the server would refuse, or null when the time is fine. */
export function timeProblem(when: When, now: Date): string | null {
	const instant = instantOf(when);
	if (!instant) return "Choose a date and a time.";
	const lead = instant.getTime() - now.getTime();
	if (lead < MIN_LEAD_MS) return "Choose a time at least a minute from now.";
	if (lead > MAX_LEAD_MS) return "Choose a time less than a year from now.";
	return null;
}

export type CheckLine = { channelId: string; ok: boolean; text: string };

export type ScheduleState = {
	enabled: boolean;
	/** The line under the button: why Schedule is off, empty when it is on. */
	reason: string;
	problems: number;
};

export type AccountOptionsInput = {
	/** Null while the options load; "failed" when the request itself failed. */
	load: PostOptionsLoad | "failed" | null;
	values: OptionValues;
	/** Null while the check for the current values runs. */
	check: PostOptionsCheck | null;
};

/** How many option problems stop Schedule, and whether any account still loads or checks. */
export function optionsSummary(accounts: AccountOptionsInput[]): {
	loading: boolean;
	problems: number;
} {
	let loading = false;
	let problems = 0;
	for (const account of accounts) {
		if (account.load === null) {
			loading = true;
		} else if (account.load === "failed" || account.load.state !== "ok") {
			problems += 1;
		} else if (account.check === null) {
			loading = true;
		} else {
			problems += optionProblems(
				account.load.fields,
				account.values,
				account.check,
			).count;
		}
	}
	return { loading, problems };
}

/**
 * Whether Schedule is on. It needs a video, an account, a check line for every chosen account that is
 * current and OK, and a valid time. `lines` is null while the checks run.
 */
export function scheduleState(input: {
	videoId: string | null;
	channelIds: string[];
	lines: CheckLine[] | null;
	timeProblem: string | null;
	options?: { loading: boolean; problems: number };
}): ScheduleState {
	if (input.videoId === null || input.channelIds.length === 0) {
		return {
			enabled: false,
			reason: "Pick a video and at least one account.",
			problems: 0,
		};
	}
	if (input.lines === null) {
		return { enabled: false, reason: "Checking the post.", problems: 0 };
	}
	const failing = input.lines.filter((line) => !line.ok).length;
	if (input.options?.loading) {
		return {
			enabled: false,
			reason: "Loading the platform options.",
			problems: 0,
		};
	}
	const problems =
		failing +
		(input.timeProblem === null ? 0 : 1) +
		(input.options?.problems ?? 0);
	if (problems > 0) {
		return {
			enabled: false,
			reason: `Fix ${problems} ${problems === 1 ? "problem" : "problems"} to schedule.`,
			problems,
		};
	}
	return { enabled: true, reason: "", problems: 0 };
}

/** "Scheduled 2 posts." for the Queue's live region. */
export function scheduledMessage(count: number): string {
	return `Scheduled ${count} ${count === 1 ? "post" : "posts"}.`;
}
