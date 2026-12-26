import { describe, expect, it } from "vitest";
import { createBufferAdapter } from "./create-buffer-adapter";
import { bufferChannel, bufferCred, bufferCtx } from "./test-support";

const adapter = createBufferAdapter({ directAdapters: [] });
const youtube = { title: "A title", privacy: "public", madeForKids: "no" };

describe("YouTube post options", () => {
	it("asks for title, privacy, made for kids and type", async () => {
		const fields = await adapter.describePostOptions(
			bufferCtx(),
			{ ...bufferChannel, platform: "youtube" },
			bufferCred(),
		);
		expect(fields.map((field) => field.id)).toEqual([
			"title",
			"privacy",
			"madeForKids",
			"type",
		]);
		const byId = Object.fromEntries(fields.map((field) => [field.id, field]));
		for (const id of ["title", "privacy", "madeForKids"]) {
			expect(byId[id]).toMatchObject({ required: true });
			expect(byId[id]).not.toHaveProperty("default");
		}
		expect(byId.madeForKids).toMatchObject({ type: "select" });
		expect(byId.type).toMatchObject({ type: "select", default: "short" });
	});

	const schema = adapter.postOptionsSchema("youtube");

	it("accepts a full post and defaults the type to short", () => {
		expect(schema.parse(youtube)).toMatchObject({ type: "short" });
	});

	it.each([
		["no privacy", { ...youtube, privacy: undefined }],
		["no madeForKids", { ...youtube, madeForKids: undefined }],
		["a 101-character title", { ...youtube, title: "a".repeat(101) }],
		["a blank title", { ...youtube, title: "  " }],
		["madeForKids as a boolean", { ...youtube, madeForKids: false }],
	])("rejects %s", (_name, value) => {
		expect(schema.safeParse(value).success).toBe(false);
	});

	it("accepts a 100-character title", () => {
		expect(
			schema.safeParse({ ...youtube, title: "a".repeat(100) }).success,
		).toBe(true);
	});
});

describe("other platforms", () => {
	it("TikTok has one switch, off by default", async () => {
		const fields = await adapter.describePostOptions(
			bufferCtx(),
			{ ...bufferChannel, platform: "tiktok" },
			bufferCred(),
		);
		expect(fields).toEqual([
			expect.objectContaining({
				type: "boolean",
				id: "isAiGenerated",
				default: false,
			}),
		]);
		const schema = adapter.postOptionsSchema("tiktok");
		expect(schema.parse(undefined)).toEqual({ isAiGenerated: false });
		expect(schema.parse({ isAiGenerated: true })).toEqual({
			isAiGenerated: true,
		});
		expect(schema.safeParse({ isAiGenerated: "yes" }).success).toBe(false);
	});

	it.each(["x", "linkedin", "bluesky"] as const)(
		"%s has no fields and accepts undefined or {}",
		async (platform) => {
			expect(
				await adapter.describePostOptions(
					bufferCtx(),
					{ ...bufferChannel, platform },
					bufferCred(),
				),
			).toEqual([]);
			const schema = adapter.postOptionsSchema(platform);
			expect(schema.safeParse(undefined).success).toBe(true);
			expect(schema.safeParse({}).success).toBe(true);
			expect(schema.safeParse({ title: "a" }).success).toBe(false);
		},
	);
});
