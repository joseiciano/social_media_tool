/** The keys that hold post ids. TikTok's docs spell the first one wrong on purpose; the second is the fallback. */
export const POST_ID_KEYS = [
	"publicaly_available_post_id",
	"publicly_available_post_id",
] as const;

const KEY_PATTERN = POST_ID_KEYS.join("|");
const LIST = new RegExp(`("(?:${KEY_PATTERN})"\\s*:\\s*)\\[([^\\]]*)\\]`, "g");
const SINGLE = new RegExp(
	`("(?:${KEY_PATTERN})"\\s*:\\s*)(-?\\d+)(?=\\s*[,}])`,
	"g",
);
const NUMBER = /(?<![\w."])-?\d+(?![\w."])/g;

/**
 * Puts quotes around every bare whole number held under a post id key, so `JSON.parse` keeps ids above 2^53 as
 * strings. Other text is not changed.
 */
export function quotePostIds(text: string): string {
	return text
		.replace(
			LIST,
			(_all, head: string, list: string) =>
				`${head}[${list.replace(NUMBER, (id) => `"${id}"`)}]`,
		)
		.replace(SINGLE, (_all, head: string, id: string) => `${head}"${id}"`);
}

/** The post ids of a parsed status answer: digit strings only, in TikTok's order. */
export function postIdsOf(value: unknown): string[] {
	const list = Array.isArray(value)
		? value
		: value === undefined
			? []
			: [value];
	return list.filter(
		(id): id is string => typeof id === "string" && /^\d{1,30}$/.test(id),
	);
}

const VIDEO_ID = /("id"\s*:\s*)(-?\d+)(?=\s*[,}])/g;

/** Puts quotes around every bare whole number held under an `id` key, so `JSON.parse` keeps video ids above 2^53 as strings. */
export function quoteVideoIds(text: string): string {
	return text.replace(
		VIDEO_ID,
		(_all, head: string, id: string) => `${head}"${id}"`,
	);
}
