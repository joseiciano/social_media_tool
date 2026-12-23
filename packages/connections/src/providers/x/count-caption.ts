const URL_WEIGHT = 23;
const DEFAULT_WEIGHT = 2;
const EMOJI_WEIGHT = 2;

/** Code point ranges X counts as 1 (the twitter-text v3 config); everything else counts 2. */
const WEIGHT_ONE_RANGES: ReadonlyArray<readonly [number, number]> = [
	[0, 4351],
	[8192, 8205],
	[8208, 8223],
	[8242, 8247],
];

const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", ")"]);
const URL_PATTERN = /https?:\/\/\S+/gu;
const URL_PREFIX = /^https?:\/\//u;
const WORD_BEFORE_URL = /[\p{L}\p{N}_@#$]$/u;

const EMOJI_PATTERN = new RegExp(
	[
		"[0-9#*]\\uFE0F?\\u20E3",
		"\\p{Regional_Indicator}{2}",
		"(?:(?![\\u0000-\\u10FF])\\p{Extended_Pictographic}|\\p{Extended_Pictographic}(?=\\uFE0F))(?:[\\uFE0F\\u{1F3FB}-\\u{1F3FF}\\u20E3]|\\u200D\\p{Extended_Pictographic})*",
	].join("|"),
	"gu",
);

function weightOfCodePoint(codePoint: number): number {
	for (const [from, to] of WEIGHT_ONE_RANGES) {
		if (codePoint >= from && codePoint <= to) return 1;
	}
	return DEFAULT_WEIGHT;
}

function countPlainText(text: string): number {
	let total = 0;
	let last = 0;
	for (const match of text.matchAll(EMOJI_PATTERN)) {
		total += countCodePoints(text.slice(last, match.index));
		total += EMOJI_WEIGHT;
		last = match.index + match[0].length;
	}
	return total + countCodePoints(text.slice(last));
}

function countCodePoints(text: string): number {
	let total = 0;
	for (const char of text) {
		total += weightOfCodePoint(char.codePointAt(0) ?? 0);
	}
	return total;
}

function urlLength(candidate: string): number {
	let end = candidate.length;
	while (end > 0 && TRAILING_PUNCTUATION.has(candidate.charAt(end - 1))) end--;
	const url = candidate.slice(0, end);
	const prefix = URL_PREFIX.exec(url);
	return prefix && url.length > prefix[0].length ? end : 0;
}

/** The length X gives a post: each URL is 23, an emoji sequence is 2, other characters by range. */
export function countCaption(text: string): number {
	const normalized = text.normalize("NFC");
	let total = 0;
	let last = 0;
	for (const match of normalized.matchAll(URL_PATTERN)) {
		const start = match.index;
		if (start < last) continue;
		if (WORD_BEFORE_URL.test(normalized.slice(0, start))) continue;
		const length = urlLength(match[0]);
		if (length === 0) continue;
		total += countPlainText(normalized.slice(last, start)) + URL_WEIGHT;
		last = start + length;
	}
	return total + countPlainText(normalized.slice(last));
}
