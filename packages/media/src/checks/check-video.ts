import {
	type PlatformId,
	providerDisplayName,
	type VideoRules,
} from "@app/connections";
import { messages, normalizeName } from "./messages";

export type ProblemCode =
	| "container"
	| "codec"
	| "too_short"
	| "too_long"
	| "too_large"
	| "aspect_ratio"
	| "size_range";

export type Problem = { code: ProblemCode; message: string };

export type CheckResult = { ok: boolean; problems: Problem[] };

/** The facts about a ready video that the rules look at. */
export type CheckedVideo = {
	container: string | null;
	videoCodec: string | null;
	durationSeconds: number;
	sizeBytes: number;
	width: number;
	height: number;
};

const ASPECT_TOLERANCE = 0.01;

function matchesList(list: string[], value: string | null): boolean {
	if (list.length === 0) return true;
	if (value === null) return false;
	const wanted = normalizeName(value);
	return list.some((entry) => normalizeName(entry) === wanted);
}

function matchesRatio(ratios: string[], width: number, height: number) {
	const actual = width / height;
	return ratios.some((ratio) => {
		const [w, h] = ratio.split(":").map(Number);
		if (!w || !h) return false;
		const target = w / h;
		return Math.abs(actual - target) / target <= ASPECT_TOLERANCE;
	});
}

/** Checks one video against one platform's rules. Pure. One problem per broken rule, in the order of the rules. */
export function checkVideo(input: {
	video: CheckedVideo;
	platform: PlatformId;
	rules: VideoRules;
}): CheckResult {
	const { video, rules } = input;
	const name = providerDisplayName(input.platform);
	const problems: Problem[] = [];

	if (!matchesList(rules.containers, video.container)) {
		problems.push({
			code: "container",
			message: messages.container(name, rules.containers),
		});
	}
	if (!matchesList(rules.codecs, video.videoCodec)) {
		problems.push({
			code: "codec",
			message: messages.codec(name, rules.codecs),
		});
	}
	if (video.durationSeconds < rules.minDurationSeconds) {
		problems.push({
			code: "too_short",
			message: messages.tooShort(name, rules.minDurationSeconds),
		});
	} else if (video.durationSeconds > rules.maxDurationSeconds) {
		problems.push({
			code: "too_long",
			message: messages.tooLong(name, rules.maxDurationSeconds),
		});
	}
	if (video.sizeBytes > rules.maxFileSizeBytes) {
		problems.push({
			code: "too_large",
			message: messages.tooLarge(name, rules.maxFileSizeBytes),
		});
	}
	if (
		rules.aspectRatios.length > 0 &&
		!matchesRatio(rules.aspectRatios, video.width, video.height)
	) {
		problems.push({
			code: "aspect_ratio",
			message: messages.aspectRatio(name, rules.aspectRatios),
		});
	}
	const range = rules.sizeRange;
	if (
		range !== null &&
		(video.width < range.minWidth ||
			video.width > range.maxWidth ||
			video.height < range.minHeight ||
			video.height > range.maxHeight)
	) {
		problems.push({
			code: "size_range",
			message: messages.sizeRange(name, range),
		});
	}
	return { ok: problems.length === 0, problems };
}
