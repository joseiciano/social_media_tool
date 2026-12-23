import { describe, expect, it } from "vitest";
import { COMMENTARY_RESERVED, escapeCommentary } from "./commentary";

/** The reference reading of the format: a backslash makes the next character plain text. */
function plainOf(text: string): string {
	return text.replace(/\\(.)/gs, "$1");
}

describe("escapeCommentary", () => {
	it.each([..."\\|{}@[]()<>#*_~"])(
		"puts a backslash before %s",
		(character) => {
			expect(escapeCommentary(character)).toBe(`\\${character}`);
			expect(plainOf(escapeCommentary(`a${character}b`))).toBe(
				`a${character}b`,
			);
		},
	);

	it("lists exactly the 15 characters of the spec", () => {
		expect([...COMMENTARY_RESERVED]).toHaveLength(15);
	});

	it("leaves letters, digits, spaces, punctuation outside the list and emoji alone", () => {
		const plain =
			"Hello world 123 !?.,:;'\"%&+=/-$^` 😀👍🏽 café 日本語\nline two";
		expect(escapeCommentary(plain)).toBe(plain);
	});

	it("escapes a caption with a hashtag, brackets and emphasis", () => {
		const caption = "#tag (a) *b*";
		expect(escapeCommentary(caption)).toBe("\\#tag \\(a\\) \\*b\\*");
		expect(plainOf(escapeCommentary(caption))).toBe(caption);
	});

	it("round trips a caption made of every reserved character with text around it", () => {
		const caption = `x ${COMMENTARY_RESERVED} 😀 ${COMMENTARY_RESERVED}\\\\`;
		expect(plainOf(escapeCommentary(caption))).toBe(caption);
	});

	it("does not change the string it was given", () => {
		const caption = "#tag";
		escapeCommentary(caption);
		expect(caption).toBe("#tag");
	});
});
