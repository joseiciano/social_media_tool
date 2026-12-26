import { describe, expect, it } from "vitest";
import {
	hasStagedChanges,
	movedPostsSentence,
	reviewLines,
	switchToApiHref,
} from "./staged-changes";

describe("review box text", () => {
	it("says how many posts move and where videos stay", () => {
		expect(movedPostsSentence(3, true, "My content")).toBe(
			"3 scheduled posts move with this account. Videos stay in My content.",
		);
		expect(movedPostsSentence(1, true, "My content")).toBe(
			"1 scheduled post moves with this account. Videos stay in My content.",
		);
	});

	it("leaves the sentence out when no scheduler registered", () => {
		expect(movedPostsSentence(0, false, "My content")).toBeNull();
		const [line] = reviewLines({
			staged: { profileId: "p2" },
			fromProfileName: "My content",
			toProfileName: "Tech",
			queuedPosts: 0,
			showQueuedPosts: false,
		});
		expect(line).toEqual({
			id: "profile",
			what: "Profile: My content → Tech",
			effect: null,
		});
	});

	it("has no lines without a staged change", () => {
		expect(hasStagedChanges({})).toBe(false);
		expect(
			reviewLines({
				staged: {},
				fromProfileName: "A",
				toProfileName: undefined,
				queuedPosts: 2,
				showQueuedPosts: true,
			}),
		).toEqual([]);
	});
});

describe("publish method lines", () => {
	it("says what each switch costs or frees", () => {
		const base = {
			fromProfileName: "A",
			toProfileName: undefined,
			queuedPosts: 0,
			showQueuedPosts: false,
			platformName: "Fake",
		};
		expect(
			reviewLines({
				...base,
				staged: { publishVia: "buffer", bufferChannelId: "b1" },
				currentVia: "api",
			}),
		).toEqual([
			{
				id: "publish-via",
				what: "Publish with: Fake API → Buffer",
				effect: "Uses 1 Buffer channel. Insights stop for this account.",
			},
		]);
		expect(
			reviewLines({
				...base,
				staged: { publishVia: "api" },
				currentVia: "buffer",
			}),
		).toEqual([
			{
				id: "publish-via",
				what: "Publish with: Buffer → Fake API",
				effect: "Frees 1 Buffer channel. Insights start at the next sync.",
			},
		]);
		expect(hasStagedChanges({ publishVia: "buffer" })).toBe(true);
	});

	it("builds the sign-in address with the staged profile and no token", () => {
		const href = switchToApiHref({
			platform: "fake",
			channelId: "c1",
			handle: "@ada",
			profileId: "p2",
		});
		const url = new URL(href, "http://x");
		expect(url.pathname).toBe("/connect/fake/start");
		expect(url.searchParams.get("intent")).toBe("switch_to_api");
		expect(url.searchParams.get("channel")).toBe("c1");
		expect(JSON.parse(url.searchParams.get("staged") ?? "")).toEqual({
			profileId: "p2",
		});
		expect(
			new URL(
				switchToApiHref({
					platform: "fake",
					channelId: "c1",
					handle: "@a",
					profileId: undefined,
				}),
				"http://x",
			).searchParams.has("staged"),
		).toBe(false);
	});
});
