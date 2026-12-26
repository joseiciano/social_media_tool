/** TikTok counts the caption (`title`) in UTF-16 code units, so an emoji is 2 and an accented letter in NFC is 1. */
export function countCaption(text: string): number {
	return text.length;
}
