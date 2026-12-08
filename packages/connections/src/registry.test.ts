import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getAdapter, listProviders, UnknownProviderError } from "./registry";

const on = { ...env, DEV_ROUTES: "1" };
const off = { ...env, DEV_ROUTES: undefined } as unknown as Env;

describe("provider registry", () => {
	it("has the Fake adapter only when DEV_ROUTES is 1", () => {
		expect(getAdapter("fake", on).id).toBe("fake");
		expect(listProviders(on).map((p) => p.id)).toContain("fake");
		expect(() => getAdapter("fake", off)).toThrow(UnknownProviderError);
		expect(listProviders(off)).toEqual([]);
		expect(() => getAdapter("fake", { ...env, DEV_ROUTES: "0" })).toThrow(
			UnknownProviderError,
		);
		expect(() => getAdapter("fake", { ...env, DEV_ROUTES: "true" })).toThrow(
			UnknownProviderError,
		);
	});

	it("lists each provider as configured from isConfigured", () => {
		expect(listProviders(on)).toEqual([
			{
				id: "fake",
				displayName: "Fake",
				platforms: ["fake"],
				configured: true,
				revokes: true,
			},
		]);
	});

	it("throws for an unknown id", () => {
		expect(() => getAdapter("nope", on)).toThrow(UnknownProviderError);
		expect(() => getAdapter("", on)).toThrow(UnknownProviderError);
	});
});
