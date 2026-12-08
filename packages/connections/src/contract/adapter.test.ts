import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ProviderAdapter } from "./adapter";

const secretSchema = z.object({ accessToken: z.string() });

const minimal = {
	id: "fake",
	displayName: "Fake",
	platforms: ["fake"],
	secretSchema,
	isConfigured: () => true,
	capabilities: {
		metrics: false,
		deletePost: false,
		revoke: false,
		refresh: false,
	},
	beginAuthorization: async (_ctx, input) => ({
		url: `https://example.test/?state=${input.state}`,
		state: input.state,
		pending: null,
	}),
	completeAuthorization: async () => ({
		credential: {
			externalAccountId: "1",
			secret: { accessToken: "t" },
			accessExpiresAt: null,
			refreshExpiresAt: null,
			scopes: [],
		},
	}),
	listAccounts: async () => [],
	videoRules: () => ({
		containers: ["mp4"],
		codecs: ["h264"],
		minDurationSeconds: 1,
		maxDurationSeconds: 60,
		maxFileSizeBytes: 1_000_000,
		aspectRatios: ["9:16"],
		sizeRange: null,
		captionMaxLength: 100,
	}),
	describePostOptions: async () => [],
	postOptionsSchema: () => z.object({}),
	publish: async () => ({ externalPostId: "p1", url: null }),
} satisfies ProviderAdapter<typeof secretSchema>;

describe("ProviderAdapter", () => {
	it("a minimal plain object satisfies the contract", () => {
		const adapter: ProviderAdapter = minimal;
		expect(adapter.id).toBe("fake");
	});
});
