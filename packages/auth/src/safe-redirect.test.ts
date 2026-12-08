import { describe, expect, it } from "vitest";
import { safeRedirect } from "./safe-redirect";

const ORIGIN = "https://app.example.test";

describe("safeRedirect", () => {
	it("keeps a same-origin path with its query", () => {
		expect(safeRedirect("/queue?profile=all", ORIGIN)).toBe(
			"/queue?profile=all",
		);
		expect(safeRedirect("/", ORIGIN)).toBe("/");
	});

	it.each([
		"https://evil.example",
		"//evil.example",
		"/\\evil.example",
		"/\t/evil.example",
		"queue",
		"",
		"javascript:alert(1)",
	])("sends %j to /", (value) => {
		expect(safeRedirect(value, ORIGIN)).toBe("/");
	});

	it("sends a non-string to /", () => {
		expect(safeRedirect(undefined, ORIGIN)).toBe("/");
		expect(safeRedirect(["/queue"], ORIGIN)).toBe("/");
	});
});
