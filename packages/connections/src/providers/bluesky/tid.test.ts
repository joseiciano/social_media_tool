import { describe, expect, it } from "vitest";
import { TID_PATTERN, tidOf } from "./tid";

describe("tidOf", () => {
	it("gives the same 13-character TID for the same key and another for another key", async () => {
		const first = await tidOf("post-key-1");
		expect(await tidOf("post-key-1")).toBe(first);
		expect(first).toMatch(TID_PATTERN);
		expect(await tidOf("post-key-2")).not.toBe(first);
	});

	it("only uses valid TID characters for many keys", async () => {
		for (let index = 0; index < 200; index++) {
			expect(await tidOf(crypto.randomUUID())).toMatch(TID_PATTERN);
		}
	});
});
