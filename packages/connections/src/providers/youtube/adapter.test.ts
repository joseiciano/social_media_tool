import { describe, expect, it } from "vitest";
import {
	type AdapterKitOptions,
	adapterKitCases,
	failingFetch,
} from "../../../testing";
import { isTypedError, PermanentError } from "../../errors";
import { getAdapter, listProviders } from "../../registry";
import { youtubeAdapter } from "./adapter";
import { madeForKidsOf, YoutubePostOptions } from "./options";
import { YOUTUBE_VIDEO_RULES } from "./rules";
import { YoutubeSecret } from "./secret";
import {
	VALID_YOUTUBE_OPTIONS,
	youtubeChannel,
	youtubeCred,
	youtubeCtx,
	youtubeEnv,
	youtubePublishInput,
	youtubeSecret,
} from "./test-support";

const options: AdapterKitOptions<typeof youtubeAdapter.secretSchema> = {
	vendor: (scenario) =>
		youtubeCtx({
			fetch:
				scenario.kind === "ok"
					? async () => Response.json({})
					: failingFetch(scenario.kind),
		}),
	cred: youtubeCred(),
	channel: youtubeChannel,
	publishInput: youtubePublishInput(),
	// publish: staged publish has its own per-step error table (ticket 07). listAccounts: temporary, the stub throws; ticket 02 removes it.
	skipErrorMapping: ["publish", "listAccounts"],
};

/** Cases that need a working vendor call. Tickets 02 and 04 replace the not-ready stubs and drop each name from this list. */
const NEEDS_VENDOR = new Set([
	"publish returns an externalPostId",
	"beginAuthorization returns a url and pending",
	"listAccounts returns well-formed candidates",
]);

describe("adapter kit: youtube", () => {
	for (const kitCase of adapterKitCases(youtubeAdapter, options)) {
		if (NEEDS_VENDOR.has(kitCase.name)) continue;
		it(kitCase.name, kitCase.run);
	}
});

describe("adapter kit filter", () => {
	it("names only kit cases that exist, so a rename fails here", () => {
		const names = new Set(
			adapterKitCases(youtubeAdapter, options).map((kitCase) => kitCase.name),
		);
		for (const name of NEEDS_VENDOR) expect(names.has(name)).toBe(true);
	});
});

describe("not-ready stubs", () => {
	const ctx = youtubeCtx();
	const cred = youtubeCred();
	const calls: Record<string, () => Promise<unknown>> = {
		beginAuthorization: () =>
			youtubeAdapter.beginAuthorization(ctx, {
				redirectUri: "https://app.example/connect/youtube/callback",
				state: "s",
			}),
		completeAuthorization: () =>
			youtubeAdapter.completeAuthorization(ctx, {
				redirectUri: "https://app.example/connect/youtube/callback",
				params: new URLSearchParams(),
				pending: null,
			}),
		listAccounts: () => youtubeAdapter.listAccounts(ctx, cred, "youtube"),
		publish: () => youtubeAdapter.publish(ctx, youtubePublishInput(), cred),
	};

	for (const [name, call] of Object.entries(calls)) {
		it(`${name} fails with a permanent "not ready" error and no vendor call`, async () => {
			const error = await call().catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(PermanentError);
			expect(isTypedError(error)).toBe(true);
			expect((error as PermanentError).userMessage).toBe(
				"YouTube is not ready yet.",
			);
		});
	}
});

describe("videoRules and countCaption", () => {
	it("is mp4, mov or webm of any codec, 1 to 43,200 seconds, 256 GB, caption 5000", () => {
		expect(youtubeAdapter.videoRules("youtube")).toEqual({
			containers: ["mp4", "mov", "webm"],
			codecs: [],
			minDurationSeconds: 1,
			maxDurationSeconds: 43_200,
			maxFileSizeBytes: 274_877_906_944,
			aspectRatios: [],
			sizeRange: null,
			captionMaxLength: 5000,
		});
		expect(YOUTUBE_VIDEO_RULES.captionMaxLength).toBe(5000);
	});

	it("counts the caption in UTF-8 bytes", () => {
		expect(youtubeAdapter.countCaption("youtube", "hello")).toBe(5);
		expect(youtubeAdapter.countCaption("youtube", "€".repeat(1700))).toBe(5100);
		expect(youtubeAdapter.countCaption("youtube", "")).toBe(0);
	});
});

describe("post options", () => {
	const schema = youtubeAdapter.postOptionsSchema("youtube");

	function errorPaths(input: unknown): string[] {
		const result = schema.safeParse(input);
		expect(result.success).toBe(false);
		return (result.error?.issues ?? []).map((issue) => issue.path.join("."));
	}

	it("accepts a full valid set, and defaults notifySubscribers to true", () => {
		expect(schema.safeParse(VALID_YOUTUBE_OPTIONS).success).toBe(true);
		const { notifySubscribers: _omit, ...rest } = VALID_YOUTUBE_OPTIONS;
		expect(YoutubePostOptions.parse(rest).notifySubscribers).toBe(true);
		expect(
			YoutubePostOptions.parse({ ...rest, notifySubscribers: false })
				.notifySubscribers,
		).toBe(false);
	});

	it("accepts a title of exactly 100 characters", () => {
		expect(
			schema.safeParse({ ...VALID_YOUTUBE_OPTIONS, title: "x".repeat(100) })
				.success,
		).toBe(true);
	});

	it("rejects a missing, empty or blank title with the error on title", () => {
		const { title: _omit, ...rest } = VALID_YOUTUBE_OPTIONS;
		expect(errorPaths(rest)).toEqual(["title"]);
		expect(errorPaths({ ...rest, title: "" })).toEqual(["title"]);
		expect(errorPaths({ ...rest, title: "   " })).toEqual(["title"]);
	});

	it("rejects a 101-character title and < or > in the title, each on title", () => {
		expect(
			errorPaths({ ...VALID_YOUTUBE_OPTIONS, title: "x".repeat(101) }),
		).toEqual(["title"]);
		expect(errorPaths({ ...VALID_YOUTUBE_OPTIONS, title: "a <b>" })).toEqual([
			"title",
		]);
		expect(errorPaths({ ...VALID_YOUTUBE_OPTIONS, title: "a > b" })).toEqual([
			"title",
		]);
	});

	it("rejects a missing or unknown privacy and madeForKids, on their own ids", () => {
		const { privacy: _p, madeForKids: _m, ...rest } = VALID_YOUTUBE_OPTIONS;
		expect(errorPaths({ ...rest, madeForKids: "no" })).toEqual(["privacy"]);
		expect(errorPaths({ ...rest, privacy: "public" })).toEqual(["madeForKids"]);
		expect(
			errorPaths({ ...rest, privacy: "friends", madeForKids: "maybe" }).sort(),
		).toEqual(["madeForKids", "privacy"]);
	});

	it("maps yes and no to a boolean", () => {
		expect(madeForKidsOf("yes")).toBe(true);
		expect(madeForKidsOf("no")).toBe(false);
	});

	it("describes the four fields without a vendor call, matching the schema", async () => {
		const fields = await youtubeAdapter.describePostOptions(
			youtubeCtx(),
			youtubeChannel,
			youtubeCred(),
		);
		expect(
			fields.map((field) => [field.id, field.type, field.required]),
		).toEqual([
			["title", "text", true],
			["privacy", "select", true],
			["madeForKids", "select", true],
			["notifySubscribers", "boolean", undefined],
		]);
		const select = (id: string) =>
			fields.find((field) => field.id === id && field.type === "select");
		for (const id of ["privacy", "madeForKids"] as const) {
			const field = select(id);
			expect(
				field && "default" in field ? field.default : undefined,
			).toBeUndefined();
		}
		const choices = (id: string) => {
			const field = select(id);
			return field?.type === "select"
				? field.choices.map((choice) => choice.value)
				: [];
		};
		for (const value of choices("privacy")) {
			expect(
				schema.safeParse({ ...VALID_YOUTUBE_OPTIONS, privacy: value }).success,
			).toBe(true);
		}
		for (const value of choices("madeForKids")) {
			expect(
				schema.safeParse({ ...VALID_YOUTUBE_OPTIONS, madeForKids: value })
					.success,
			).toBe(true);
		}
		expect(choices("privacy")).toEqual(["public", "unlisted", "private"]);
		expect(choices("madeForKids")).toEqual(["yes", "no"]);
		const notify = fields.find((field) => field.id === "notifySubscribers");
		expect(notify).toMatchObject({ type: "boolean", default: true });
	});
});

describe("secretSchema", () => {
	it("needs an access token, a refresh token and a channel id", () => {
		expect(YoutubeSecret.safeParse(youtubeSecret()).success).toBe(true);
		for (const key of ["accessToken", "refreshToken", "channelId"] as const) {
			expect(
				YoutubeSecret.safeParse({ ...youtubeSecret(), [key]: "" }).success,
			).toBe(false);
		}
	});
});

describe("registry", () => {
	it("lists YouTube without a connect input", () => {
		const listing = listProviders(youtubeEnv).find(
			(entry) => entry.id === "youtube",
		);
		expect(listing).toMatchObject({
			displayName: "YouTube",
			platforms: ["youtube"],
			configured: true,
			revokes: false,
			refreshes: false,
		});
		expect(listing).not.toHaveProperty("connectInput");
		expect(getAdapter("youtube", youtubeEnv).id).toBe("youtube");
	});

	it("is configured only when both secrets are set", () => {
		const base = {
			...youtubeEnv,
			YOUTUBE_CLIENT_ID: "",
			YOUTUBE_CLIENT_SECRET: "",
		} as Env;
		expect(youtubeAdapter.isConfigured(base)).toBe(false);
		expect(
			youtubeAdapter.isConfigured({ ...base, YOUTUBE_CLIENT_ID: "id" }),
		).toBe(false);
		expect(
			youtubeAdapter.isConfigured({ ...base, YOUTUBE_CLIENT_SECRET: "s" }),
		).toBe(false);
		expect(
			youtubeAdapter.isConfigured({
				...base,
				YOUTUBE_CLIENT_ID: "id",
				YOUTUBE_CLIENT_SECRET: "s",
			}),
		).toBe(true);
	});
});
