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
		expect(listProviders(off).map((p) => p.id)).toEqual(["bluesky"]);
		expect(() => getAdapter("fake", { ...env, DEV_ROUTES: "0" })).toThrow(
			UnknownProviderError,
		);
		expect(() => getAdapter("fake", { ...env, DEV_ROUTES: "true" })).toThrow(
			UnknownProviderError,
		);
	});

	it("has the fake Buffer adapter only when DEV_ROUTES is 1", () => {
		expect(getAdapter("buffer", on).id).toBe("buffer");
		expect(listProviders(on).map((p) => p.id)).toContain("buffer");
		expect(listProviders(off).map((p) => p.id)).not.toContain("buffer");
		expect(() => getAdapter("buffer", off)).toThrow(UnknownProviderError);
		expect(() => getAdapter("buffer", { ...env, DEV_ROUTES: "0" })).toThrow(
			UnknownProviderError,
		);
	});

	it("lists each provider as configured from isConfigured", () => {
		expect(listProviders(on)).toEqual([
			{
				id: "bluesky",
				displayName: "Bluesky",
				platforms: ["bluesky"],
				configured: true,
				revokes: false,
				refreshes: false,
				connectInput: {
					label: "Bluesky handle",
					placeholder: "you.bsky.social",
				},
			},
			{
				id: "fake",
				displayName: "Fake",
				platforms: ["fake"],
				configured: true,
				revokes: true,
				refreshes: true,
			},
			{
				id: "buffer",
				displayName: "Buffer",
				platforms: ["fake"],
				configured: true,
				revokes: false,
				refreshes: true,
			},
		]);
	});

	it("lists Bluesky as not configured without its key on a public address", () => {
		const bare = {
			...off,
			BLUESKY_CLIENT_PRIVATE_JWK: "",
			BETTER_AUTH_URL: "https://app.example",
		} as Env;
		expect(
			listProviders(bare).find((entry) => entry.id === "bluesky")?.configured,
		).toBe(false);
	});

	it("throws for an unknown id", () => {
		expect(() => getAdapter("nope", on)).toThrow(UnknownProviderError);
		expect(() => getAdapter("", on)).toThrow(UnknownProviderError);
	});
});
