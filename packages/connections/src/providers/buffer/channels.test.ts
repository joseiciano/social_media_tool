import { describe, expect, it } from "vitest";
import {
	type BufferChannelRecord,
	DISCONNECTED_REASON,
	LOCKED_REASON,
	SERVICE_PLATFORMS,
} from "./channels";
import { createFakeBuffer, ORGANIZATION_1 } from "./fake-buffer-http";
import {
	bufferCred,
	bufferCtx,
	bufferSecret,
	testBufferAdapter,
} from "./test-support";

const record = (
	overrides: Partial<BufferChannelRecord>,
): BufferChannelRecord => ({
	id: "c",
	name: "n",
	displayName: "N",
	service: "twitter",
	serviceId: "s",
	isLocked: false,
	isDisconnected: false,
	type: "profile",
	...overrides,
});

const recorded: BufferChannelRecord[] = [
	record({ id: "c-tiktok", service: "tiktok", serviceId: "tt-1", name: "tt" }),
	record({
		id: "c-x",
		service: "twitter",
		serviceId: "x-1",
		name: "xuser",
		displayName: "X User",
	}),
	record({
		id: "c-yt",
		service: "youtube",
		serviceId: "UC-1",
		name: "yt",
		isLocked: true,
	}),
	record({
		id: "c-bsky",
		service: "bluesky",
		serviceId: "did:plc:1",
		name: "bs",
		isDisconnected: true,
	}),
	record({ id: "c-ig", service: "instagram", serviceId: "ig-1", name: "ig" }),
];

function setup(channels = recorded) {
	const fake = createFakeBuffer({
		organizations: [ORGANIZATION_1],
		channels: { [ORGANIZATION_1.id]: channels },
		knownAccessTokens: ["fake-access-0"],
	});
	const secret = bufferSecret({ organizationId: ORGANIZATION_1.id });
	return {
		fake,
		ctx: bufferCtx({ fetch: fake.fetch }),
		cred: bufferCred({ secret }),
	};
}

describe("listAccounts with an organization", () => {
	it("returns only the X channel for x, keyed by serviceId", async () => {
		const { ctx, cred } = setup();
		expect(await testBufferAdapter.listAccounts(ctx, cred, "x")).toEqual([
			{
				platform: "x",
				externalAccountId: "x-1",
				vendorChannelId: "c-x",
				handle: "xuser",
				displayName: "X User",
			},
		]);
	});

	it("returns a locked channel with its reason", async () => {
		const { ctx, cred } = setup();
		const accounts = await testBufferAdapter.listAccounts(ctx, cred, "youtube");
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({
			vendorChannelId: "c-yt",
			disabledReason: LOCKED_REASON,
		});
	});

	it("returns a disconnected channel with its reason", async () => {
		const { ctx, cred } = setup();
		const accounts = await testBufferAdapter.listAccounts(ctx, cred, "bluesky");
		expect(accounts[0]?.disabledReason).toBe(DISCONNECTED_REASON);
		expect(DISCONNECTED_REASON).toBe(
			"Disconnected in Buffer: reconnect it in Buffer",
		);
	});

	it("never returns an unmapped service, and tiktok stays tiktok", async () => {
		const { ctx, cred } = setup();
		expect(SERVICE_PLATFORMS.instagram).toBeUndefined();
		for (const platform of ["x", "tiktok", "bluesky", "youtube"] as const) {
			const accounts = await testBufferAdapter.listAccounts(
				ctx,
				cred,
				platform,
			);
			expect(accounts.every((entry) => entry.vendorChannelId !== "c-ig")).toBe(
				true,
			);
			expect(accounts.every((entry) => entry.platform === platform)).toBe(true);
		}
		expect(
			await testBufferAdapter.listAccounts(ctx, cred, "tiktok"),
		).toHaveLength(1);
	});

	it("sends the organization id and uses the name when displayName is empty", async () => {
		const { ctx, cred, fake } = setup([
			record({ id: "c-x", displayName: null, name: "xuser", serviceId: "x-9" }),
		]);
		const [account] = await testBufferAdapter.listAccounts(ctx, cred, "x");
		expect(account?.displayName).toBe("xuser");
		const call = fake.calls.find((entry) => entry.operation === "Channels");
		expect(call?.variables).toEqual({ organizationId: ORGANIZATION_1.id });
	});

	it("asks Buffer once", async () => {
		const { ctx, cred, fake } = setup();
		await testBufferAdapter.listAccounts(ctx, cred, "x");
		expect(fake.calls.filter((entry) => entry.operation)).toHaveLength(1);
	});

	it("refuses an answer that is not a channel list", async () => {
		const { ctx, cred } = setup([{ id: "" } as unknown as BufferChannelRecord]);
		await expect(
			testBufferAdapter.listAccounts(ctx, cred, "x"),
		).rejects.toBeInstanceOf(Error);
	});
});

describe("without an organization", () => {
	it("still lists organizations first", async () => {
		const fake = createFakeBuffer({ knownAccessTokens: ["fake-access-0"] });
		const accounts = await testBufferAdapter.listAccounts(
			bufferCtx({ fetch: fake.fetch }),
			bufferCred(),
			"x",
		);
		expect(accounts[0]?.platform).toBeNull();
		expect(fake.calls.some((entry) => entry.operation === "Channels")).toBe(
			false,
		);
	});
});
