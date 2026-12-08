import { describe, expect, it } from "vitest";
import {
	hasStagedChanges,
	movedPostsSentence,
	reviewLines,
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
