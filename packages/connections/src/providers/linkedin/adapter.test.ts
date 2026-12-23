import { describe, expect, it } from "vitest";
import {
	type AdapterKitOptions,
	adapterKitCases,
	failingFetch,
} from "../../../testing";
import { isTypedError, PermanentError } from "../../errors";
import { getAdapter, listProviders } from "../../registry";
import { linkedinAdapter } from "./adapter";
import { createFakeLinkedin } from "./fake-linkedin";
import { LINKEDIN_POST_OPTION_FIELDS } from "./options";
import { LINKEDIN_VIDEO_RULES } from "./rules";
import { LinkedinSecret } from "./secret";
import {
	LINKEDIN_MEMBER_ID,
	linkedinChannel,
	linkedinCred,
	linkedinCtx,
	linkedinEnv,
	linkedinPublishInput,
	linkedinSecret,
	VALID_LINKEDIN_OPTIONS,
} from "./test-support";

const options: AdapterKitOptions<typeof linkedinAdapter.secretSchema> = {
	vendor: (scenario) =>
		linkedinCtx({
			fetch:
				scenario.kind === "ok"
					? createFakeLinkedin({
							otherTokens: { sub: LINKEDIN_MEMBER_ID, name: "Fake Member" },
						}).fetch
					: failingFetch(scenario.kind),
		}),
	cred: linkedinCred(),
	channel: linkedinChannel,
	publishInput: linkedinPublishInput(),
	// publish: a staged publish has its own per-step error table (ticket 04).
	skipErrorMapping: ["publish"],
};

/** Cases that need a working vendor call. Ticket 04 replaces the publish stub and drops the name from this list. */
const NEEDS_VENDOR = new Set(["publish returns an externalPostId"]);

describe("adapter kit: linkedin", () => {
	for (const kitCase of adapterKitCases(linkedinAdapter, options)) {
		if (NEEDS_VENDOR.has(kitCase.name)) continue;
		it(kitCase.name, kitCase.run);
	}
});

describe("adapter kit filter", () => {
	it("names only kit cases that exist, so a rename fails here", () => {
		const names = new Set(
			adapterKitCases(linkedinAdapter, options).map((kitCase) => kitCase.name),
		);
		for (const name of NEEDS_VENDOR) expect(names.has(name)).toBe(true);
	});
});

describe("post stub", () => {
	it("uploads, waits for AVAILABLE, then fails with the not-ready sentence (ticket 04 replaces it)", async () => {
		const fake = createFakeLinkedin({
			otherTokens: { sub: LINKEDIN_MEMBER_ID, name: "Fake Member" },
		});
		const error = await linkedinAdapter
			.publish(
				linkedinCtx({ fetch: fake.fetch }),
				linkedinPublishInput(),
				linkedinCred(),
			)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(PermanentError);
		expect(isTypedError(error)).toBe(true);
		expect((error as PermanentError).userMessage).toBe(
			"LinkedIn posting is not ready yet.",
		);
		expect(fake.finalizations).toHaveLength(1);
	});
});

describe("videoRules", () => {
	it("is mp4 of any codec, 3 to 1,800 seconds, 500,000,000 bytes, caption 3000", () => {
		expect(linkedinAdapter.videoRules("linkedin")).toEqual({
			containers: ["mp4"],
			codecs: [],
			minDurationSeconds: 3,
			maxDurationSeconds: 1800,
			maxFileSizeBytes: 500_000_000,
			aspectRatios: [],
			sizeRange: null,
			captionMaxLength: 3000,
		});
		expect(LINKEDIN_VIDEO_RULES.captionMaxLength).toBe(3000);
	});

	it("has no countCaption, so the scheduler counts graphemes", () => {
		expect(linkedinAdapter).not.toHaveProperty("countCaption");
	});
});

describe("post options", () => {
	const schema = linkedinAdapter.postOptionsSchema("linkedin");

	function errorPaths(input: unknown): string[] {
		const result = schema.safeParse(input);
		expect(result.success).toBe(false);
		return (result.error?.issues ?? []).map((issue) => issue.path.join("."));
	}

	it("accepts no options and a short title", () => {
		expect(schema.safeParse({}).success).toBe(true);
		expect(schema.safeParse({ title: "x" }).success).toBe(true);
		expect(schema.safeParse(VALID_LINKEDIN_OPTIONS).success).toBe(true);
	});

	it("accepts a title of exactly 200 characters, counting emoji as one", () => {
		expect(schema.safeParse({ title: "x".repeat(200) }).success).toBe(true);
		expect(schema.safeParse({ title: "😀".repeat(200) }).success).toBe(true);
	});

	it("rejects a 201-character title with the error on title", () => {
		expect(errorPaths({ title: "x".repeat(201) })).toEqual(["title"]);
		expect(errorPaths({ title: "😀".repeat(201) })).toEqual(["title"]);
		expect(errorPaths({ title: 5 })).toEqual(["title"]);
	});

	it("describes the optional title without a vendor call, matching the schema", async () => {
		const fields = await linkedinAdapter.describePostOptions(
			linkedinCtx(),
			linkedinChannel,
			linkedinCred(),
		);
		expect(fields).toEqual(LINKEDIN_POST_OPTION_FIELDS);
		expect(
			fields.map((field) => [field.id, field.type, field.required]),
		).toEqual([["title", "text", undefined]]);
	});
});

describe("secretSchema", () => {
	it("needs an access token of up to 1,000 characters", () => {
		expect(LinkedinSecret.safeParse(linkedinSecret()).success).toBe(true);
		expect(LinkedinSecret.safeParse({ accessToken: "" }).success).toBe(false);
		expect(LinkedinSecret.safeParse({}).success).toBe(false);
		expect(
			LinkedinSecret.safeParse({ accessToken: "a".repeat(1000) }).success,
		).toBe(true);
		expect(
			LinkedinSecret.safeParse({ accessToken: "a".repeat(1001) }).success,
		).toBe(false);
	});
});

describe("registry", () => {
	it("lists LinkedIn without a connect input", () => {
		const listing = listProviders(linkedinEnv).find(
			(entry) => entry.id === "linkedin",
		);
		expect(listing).toMatchObject({
			displayName: "LinkedIn",
			platforms: ["linkedin"],
			configured: true,
			revokes: false,
			refreshes: false,
		});
		expect(listing).not.toHaveProperty("connectInput");
		expect(getAdapter("linkedin", linkedinEnv).id).toBe("linkedin");
	});

	it("is configured only when both secrets are set", () => {
		const base = {
			...linkedinEnv,
			LINKEDIN_CLIENT_ID: "",
			LINKEDIN_CLIENT_SECRET: "",
		} as Env;
		expect(linkedinAdapter.isConfigured(base)).toBe(false);
		expect(
			linkedinAdapter.isConfigured({ ...base, LINKEDIN_CLIENT_ID: "id" }),
		).toBe(false);
		expect(
			linkedinAdapter.isConfigured({ ...base, LINKEDIN_CLIENT_SECRET: "s" }),
		).toBe(false);
		expect(
			linkedinAdapter.isConfigured({
				...base,
				LINKEDIN_CLIENT_ID: "id",
				LINKEDIN_CLIENT_SECRET: "s",
			}),
		).toBe(true);
	});
});
