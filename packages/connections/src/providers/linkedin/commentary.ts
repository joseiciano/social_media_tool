/**
 * The characters LinkedIn's "little text" format treats as markup. A backslash before one makes it plain text.
 * The first live check confirms this list; it is the one place to change.
 */
export const COMMENTARY_RESERVED = "\\|{}@[]()<>#*_~";

const RESERVED = new Set(COMMENTARY_RESERVED);

/** The caption as the post `commentary`: each reserved character gets a backslash, so the post shows the caption as typed. */
export function escapeCommentary(text: string): string {
	let out = "";
	for (const character of text) {
		out += RESERVED.has(character) ? `\\${character}` : character;
	}
	return out;
}
