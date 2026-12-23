import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { fakeBufferAdapter } from "./providers/fake-buffer/adapter";
import { getAdapter, listProviders, UnknownProviderError } from "./registry";

const on = { ...env, DEV_ROUTES: "1" };
const off = { ...env, DEV_ROUTES: undefined } as unknown as Env;

describe("provider registry", () => {
	it("has the Fake adapter only when DEV_ROUTES is 1", () => {
		expect(getAdapter("fake", on).id).toBe("fake");
		expect(listProviders(on).map((p) => p.id)).toContain("fake");
		expect(() => getAdapter("fake", off)).toThrow(UnknownProviderError);
		expect(listProviders(off).map((p) => p.id)).toEqual([
			"bluesky",
			"youtube",
			"linkedin",
			"x",
			"tiktok",
			"buffer",
		]);
		expect(() => getAdapter("fake", { ...env, DEV_ROUTES: "0" })).toThrow(
			UnknownProviderError,
		);
		expect(() => getAdapter("fake", { ...env, DEV_ROUTES: "true" })).toThrow(
			UnknownProviderError,
		);
	});

	it("lists exactly one Buffer adapter: the Fake Buffer with DEV_ROUTES=1, the real one without it", () => {
		expect(getAdapter("buffer", on)).toBe(fakeBufferAdapter);
		expect(listProviders(on).filter((p) => p.id === "buffer")).toHaveLength(1);
		expect(listProviders(on).find((p) => p.id === "buffer")?.platforms).toEqual(
			["fake"],
		);
		for (const worker of [
			off,
			{ ...env, DEV_ROUTES: "0" },
			{ ...env, DEV_ROUTES: "true" },
		]) {
			const real = getAdapter("buffer", worker as Env);
			expect(real).not.toBe(fakeBufferAdapter);
			expect(real.platforms).toEqual([
				"x",
				"linkedin",
				"tiktok",
				"bluesky",
				"youtube",
			]);
			expect(
				listProviders(worker as Env).filter((p) => p.id === "buffer"),
			).toHaveLength(1);
			expect(listProviders(worker as Env).map((p) => p.id)).not.toContain(
				"fake",
			);
		}
	});

	it("ignores the Buffer keys with DEV_ROUTES=1", () => {
		const keyed = {
			...on,
			BUFFER_CLIENT_ID: "id",
			BUFFER_CLIENT_SECRET: "s",
		} as Env;
		expect(getAdapter("buffer", keyed)).toBe(fakeBufferAdapter);
	});

	it("lists the real Buffer as not configured without both keys", () => {
		const buffer = (overrides: Partial<Env>) =>
			listProviders({ ...off, ...overrides } as Env).find(
				(entry) => entry.id === "buffer",
			)?.configured;
		expect(buffer({})).toBe(false);
		expect(buffer({ BUFFER_CLIENT_ID: "id" })).toBe(false);
		expect(buffer({ BUFFER_CLIENT_SECRET: "s" })).toBe(false);
		expect(buffer({ BUFFER_CLIENT_ID: "id", BUFFER_CLIENT_SECRET: "s" })).toBe(
			true,
		);
	});

	it("lists each provider as configured from isConfigured", () => {
		expect(listProviders(on)).toEqual([
			{
				id: "bluesky",
				displayName: "Bluesky",
				platforms: ["bluesky"],
				configured: true,
				revokes: true,
				refreshes: true,
				connectInput: {
					label: "Bluesky handle",
					placeholder: "you.bsky.social",
				},
			},
			{
				id: "youtube",
				displayName: "YouTube",
				platforms: ["youtube"],
				configured: true,
				revokes: true,
				refreshes: true,
			},
			{
				id: "linkedin",
				displayName: "LinkedIn",
				platforms: ["linkedin"],
				configured: true,
				revokes: false,
				refreshes: false,
			},
			{
				id: "x",
				displayName: "X",
				platforms: ["x"],
				configured: true,
				revokes: true,
				refreshes: true,
			},
			{
				id: "tiktok",
				displayName: "TikTok",
				platforms: ["tiktok"],
				configured: true,
				revokes: true,
				refreshes: true,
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

	it("lists YouTube as not configured unless both secrets are set", () => {
		const youtube = (overrides: Partial<Env>) =>
			listProviders({ ...off, ...overrides } as Env).find(
				(entry) => entry.id === "youtube",
			)?.configured;
		expect(youtube({ YOUTUBE_CLIENT_ID: "", YOUTUBE_CLIENT_SECRET: "" })).toBe(
			false,
		);
		expect(youtube({ YOUTUBE_CLIENT_SECRET: "" })).toBe(false);
		expect(youtube({})).toBe(true);
	});

	it("lists LinkedIn as not configured unless both secrets are set", () => {
		const linkedin = (overrides: Partial<Env>) =>
			listProviders({ ...off, ...overrides } as Env).find(
				(entry) => entry.id === "linkedin",
			)?.configured;
		expect(
			linkedin({ LINKEDIN_CLIENT_ID: "", LINKEDIN_CLIENT_SECRET: "" }),
		).toBe(false);
		expect(linkedin({ LINKEDIN_CLIENT_SECRET: "" })).toBe(false);
		expect(linkedin({})).toBe(true);
	});

	it("lists X as not configured unless both secrets are set", () => {
		const x = (overrides: Partial<Env>) =>
			listProviders({ ...off, ...overrides } as Env).find(
				(entry) => entry.id === "x",
			)?.configured;
		expect(x({ X_CLIENT_ID: "", X_CLIENT_SECRET: "" })).toBe(false);
		expect(x({ X_CLIENT_SECRET: "" })).toBe(false);
		expect(x({ X_CLIENT_ID: "" })).toBe(false);
		expect(x({})).toBe(true);
	});

	it("lists TikTok as not configured unless both secrets are set", () => {
		const tiktok = (overrides: Partial<Env>) =>
			listProviders({ ...off, ...overrides } as Env).find(
				(entry) => entry.id === "tiktok",
			)?.configured;
		expect(tiktok({ TIKTOK_CLIENT_KEY: "", TIKTOK_CLIENT_SECRET: "" })).toBe(
			false,
		);
		expect(tiktok({ TIKTOK_CLIENT_SECRET: "" })).toBe(false);
		expect(tiktok({ TIKTOK_CLIENT_KEY: "" })).toBe(false);
		expect(tiktok({})).toBe(true);
	});

	it("throws for an unknown id", () => {
		expect(() => getAdapter("nope", on)).toThrow(UnknownProviderError);
		expect(() => getAdapter("", on)).toThrow(UnknownProviderError);
	});
});
