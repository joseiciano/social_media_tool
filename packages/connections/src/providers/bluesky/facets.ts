export const LINK_FEATURE = "app.bsky.richtext.facet#link";
export const TAG_FEATURE = "app.bsky.richtext.facet#tag";

export type Facet = {
	index: { byteStart: number; byteEnd: number };
	features: (
		| { $type: typeof LINK_FEATURE; uri: string }
		| { $type: typeof TAG_FEATURE; tag: string }
	)[];
};

const encoder = new TextEncoder();

function byteLength(text: string): number {
	return encoder.encode(text).length;
}

/** The URL rule of the Bluesky app: a scheme, or a bare domain; it must start the text or follow a space or "(". */
const URL_PATTERN =
	/(^|\s|\()((https?:\/\/[\S]+)|((?<domain>[a-z][a-z0-9]*(\.[a-z0-9]+)+)[\S]*))/gim;

/** The hashtag rule of the Bluesky app: `#` after a space or the start, at least one character that is not a digit or punctuation. */
// Built from a string so the invisible characters stay readable as escapes.
const INVISIBLE = String.raw`\u00AD\u2060\u200A\u200B\u200C\u200D\u20e2`;
const TAG_PATTERN = new RegExp(
	String.raw`(^|\s)[#＃]((?!\ufe0f)[^\s${INVISIBLE}]*[^\d\s\p{P}${INVISIBLE}]+[^\s${INVISIBLE}]*)`,
	"gu",
);

const TAG_MAX_LENGTH = 64;

/** Common top-level domains; every two-letter code also counts. A bare "file.txt" is not a link. */
const COMMON_TLDS = new Set([
	"com",
	"org",
	"net",
	"edu",
	"gov",
	"mil",
	"int",
	"info",
	"biz",
	"name",
	"pro",
	"app",
	"dev",
	"blog",
	"social",
	"online",
	"site",
	"tech",
	"store",
	"shop",
	"xyz",
	"club",
	"live",
	"news",
	"media",
	"video",
	"cloud",
	"page",
	"link",
	"world",
	"today",
	"studio",
	"design",
	"art",
	"agency",
	"email",
	"network",
	"digital",
	"company",
	"fm",
	"tv",
]);

function isValidDomain(domain: string): boolean {
	const labels = domain.toLowerCase().split(".");
	const tld = labels[labels.length - 1] ?? "";
	return (
		labels.length >= 2 &&
		labels.every((label) => label.length > 0 && label.length <= 63) &&
		(COMMON_TLDS.has(tld) || /^[a-z]{2}$/.test(tld))
	);
}

function linkFacets(text: string): Facet[] {
	const facets: Facet[] = [];
	for (const match of text.matchAll(URL_PATTERN)) {
		let uri = match[2];
		if (!uri) continue;
		if (!/^https?:\/\//i.test(uri)) {
			const domain = match.groups?.domain;
			if (!domain || !isValidDomain(domain)) continue;
			uri = `https://${uri}`;
		}
		const start = match.index + (match[1]?.length ?? 0);
		let end = start + (match[2]?.length ?? 0);
		if (/[.,;:!?]$/.test(uri)) {
			uri = uri.slice(0, -1);
			end -= 1;
		}
		if (/[)]$/.test(uri) && !uri.includes("(")) {
			uri = uri.slice(0, -1);
			end -= 1;
		}
		facets.push({
			index: {
				byteStart: byteLength(text.slice(0, start)),
				byteEnd: byteLength(text.slice(0, end)),
			},
			features: [{ $type: LINK_FEATURE, uri }],
		});
	}
	return facets;
}

function tagFacets(text: string): Facet[] {
	const facets: Facet[] = [];
	for (const match of text.matchAll(TAG_PATTERN)) {
		const tag = (match[2] ?? "").trim().replace(/\p{P}+$/gu, "");
		if (tag.length === 0 || tag.length > TAG_MAX_LENGTH) continue;
		const start = match.index + (match[1]?.length ?? 0);
		facets.push({
			index: {
				byteStart: byteLength(text.slice(0, start)),
				byteEnd: byteLength(text.slice(0, start + 1 + tag.length)),
			},
			features: [{ $type: TAG_FEATURE, tag }],
		});
	}
	return facets;
}

/**
 * Links and hashtags of a caption as `app.bsky.richtext.facet` entries with UTF-8 byte offsets,
 * found with the rules of the Bluesky app. Mentions stay plain text. A tag is sent without its `#`.
 */
export function detectFacets(text: string): Facet[] {
	return [...linkFacets(text), ...tagFacets(text)].sort(
		(a, b) => a.index.byteStart - b.index.byteStart,
	);
}
