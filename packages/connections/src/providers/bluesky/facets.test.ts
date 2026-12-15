import { describe, expect, it } from "vitest";
import { detectFacets, LINK_FEATURE, TAG_FEATURE } from "./facets";

const bytes = new TextEncoder();
const decoder = new TextDecoder();

/** What each facet covers, read by slicing the UTF-8 bytes of the text with its offsets. */
function covered(text: string) {
	const data = bytes.encode(text);
	return detectFacets(text).map((facet) => ({
		slice: decoder.decode(
			data.slice(facet.index.byteStart, facet.index.byteEnd),
		),
		features: facet.features,
	}));
}

const link = (uri: string) => ({ $type: LINK_FEATURE, uri });
const tag = (value: string) => ({ $type: TAG_FEATURE, tag: value });

describe("detectFacets", () => {
	const cases: Array<{
		name: string;
		text: string;
		expected: Array<{ slice: string; features: unknown[] }>;
	}> = [
		{
			name: "plain text has no facet",
			text: "Just a caption.",
			expected: [],
		},
		{
			name: "emoji, accents, CJK, a URL with a path and query, trailing punctuation, two tags and a mention",
			text: "Café 🎉 日本語 @ada.bsky.social see https://example.com/a/b?x=1&y=2#top. #résumé #日本語!",
			expected: [
				{
					slice: "https://example.com/a/b?x=1&y=2#top",
					features: [link("https://example.com/a/b?x=1&y=2#top")],
				},
				{ slice: "#résumé", features: [tag("résumé")] },
				{ slice: "#日本語", features: [tag("日本語")] },
			],
		},
		{
			name: "a family emoji and a flag before a link count in bytes, not characters",
			text: "👨‍👩‍👧‍👦 🇯🇵 https://example.org",
			expected: [
				{
					slice: "https://example.org",
					features: [link("https://example.org")],
				},
			],
		},
		{
			name: "a bare domain gets https",
			text: "visit example.com/path now",
			expected: [
				{
					slice: "example.com/path",
					features: [link("https://example.com/path")],
				},
			],
		},
		{
			name: "trailing punctuation is cut from a link",
			text: "Go to https://example.com/x, then https://example.com/y! Or https://example.com/z?",
			expected: [
				{
					slice: "https://example.com/x",
					features: [link("https://example.com/x")],
				},
				{
					slice: "https://example.com/y",
					features: [link("https://example.com/y")],
				},
				{
					slice: "https://example.com/z",
					features: [link("https://example.com/z")],
				},
			],
		},
		{
			name: "a closing parenthesis is cut only when the link has no opening one",
			text: "(see https://example.com/a) and https://example.com/wiki/Foo_(bar)",
			expected: [
				{
					slice: "https://example.com/a",
					features: [link("https://example.com/a")],
				},
				{
					slice: "https://example.com/wiki/Foo_(bar)",
					features: [link("https://example.com/wiki/Foo_(bar)")],
				},
			],
		},
		{
			name: "text that only looks like a domain is not a link",
			text: "Read file.txt and e.g. this, v1.2 too",
			expected: [],
		},
		{
			name: "a lone number is not a tag; a tag with a digit and a letter is",
			text: "#1 beats #2024 but #2024edition and #a1 are tags",
			expected: [
				{ slice: "#2024edition", features: [tag("2024edition")] },
				{ slice: "#a1", features: [tag("a1")] },
			],
		},
		{
			name: "a tag stops before the punctuation that ends it",
			text: "Great #day, #fun! (#ok) #end.",
			expected: [
				{ slice: "#day", features: [tag("day")] },
				{ slice: "#fun", features: [tag("fun")] },
				{ slice: "#end", features: [tag("end")] },
			],
		},
		{
			name: "a hash inside a word or a link is not a tag",
			text: "C#sharp and https://example.com/#anchor",
			expected: [
				{
					slice: "https://example.com/#anchor",
					features: [link("https://example.com/#anchor")],
				},
			],
		},
		{
			name: "a tag longer than 64 characters is dropped",
			text: `#${"a".repeat(65)} #${"b".repeat(64)}`,
			expected: [
				{ slice: `#${"b".repeat(64)}`, features: [tag("b".repeat(64))] },
			],
		},
		{
			name: "a mention is plain text",
			text: "hi @ada.bsky.social and @grace",
			expected: [],
		},
	];

	for (const { name, text, expected } of cases) {
		it(name, () => {
			expect(covered(text)).toEqual(expected);
		});
	}

	it("gives byte offsets, not string indexes, for text with emoji", () => {
		const text = "🎉🎉 #hi";
		const [facet] = detectFacets(text);
		expect(facet?.index).toEqual({ byteStart: 9, byteEnd: 12 });
		expect(text.indexOf("#")).toBe(5);
	});

	it("orders facets by position", () => {
		const text = "#one https://example.com #two";
		const starts = detectFacets(text).map((facet) => facet.index.byteStart);
		expect(starts).toEqual([...starts].sort((a, b) => a - b));
		expect(starts).toHaveLength(3);
	});
});
