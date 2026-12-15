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

	it.each([
		"/connect/bluesky/start?hint=evil.example",
		"/a/../connect/bluesky/start?hint=evil.example",
		"/connect%2Fbluesky%2Fstart?hint=evil.example",
		"/connect/bluesky/start?hint=&hint=evil.example",
		"/connect/bluesky/start?h%69nt=evil.example",
		"/%63onnect/bluesky/start?hint=evil.example",
		"/Connect/bluesky/start?hint=evil.example",
	])("sends %j to /", (value) => {
		expect(safeRedirect(value, ORIGIN)).toBe("/");
	});

	it("keeps a connect start without a hint", () => {
		const path = "/connect/bluesky/start?profile=p&platform=bluesky";
		expect(safeRedirect(path, ORIGIN)).toBe(path);
		const blank = "/connect/bluesky/start?profile=p&hint=";
		expect(safeRedirect(blank, ORIGIN)).toBe(blank);
		expect(safeRedirect("/queue?hint=x", ORIGIN)).toBe("/queue?hint=x");
	});
});
