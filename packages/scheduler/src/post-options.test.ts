import { env } from "cloudflare:workers";
import {
	createKeyRing,
	getAdapter,
	PermanentError,
	type PostOptionField,
	type ProviderAdapter,
	ReconnectNeededError,
	RetryableError,
} from "@app/connections";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeChannel } from "../testing/support";
import { checkPostOptions, getPostOptions } from "./post-options";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const fake = getAdapter("fake", env);
const scripted = (extra: Partial<ProviderAdapter>) => (): ProviderAdapter => ({
	...fake,
	...extra,
});

let shared: ReturnType<typeof setup> | undefined;
const sharedSetup = () => {
	shared ??= setup();
	return shared;
};

async function setup() {
	const alice = await users.create("alice");
	const bob = await users.create("bob");
	return users.inRequest(async () => {
		const { channel } = await fakeChannel(alice.workspaceId);
		return {
			workspaceId: alice.workspaceId,
			otherWorkspaceId: bob.workspaceId,
			channel,
		};
	});
}

const FIELDS: PostOptionField[] = [
	{ type: "text", id: "title", label: "Title" },
];

describe("getPostOptions", () => {
	const load = async (
		ctx: { workspaceId: string; channel: { id: string } },
		adapterOf: () => ProviderAdapter,
	) =>
		getPostOptions(
			{ workspaceId: ctx.workspaceId, channelId: ctx.channel.id },
			{
				env,
				keyRing: await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY }),
				adapterOf,
			},
		);

	it("returns the fields the platform describes and never the credential", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const result = await load(
				ctx,
				scripted({ describePostOptions: async () => FIELDS }),
			);
			expect(result).toEqual({ state: "ok", fields: FIELDS });
			expect(JSON.stringify(result)).not.toContain("fake-at-secret-token");
		});
	});

	it("hands the platform the credential of the channel", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			let seen: string | undefined;
			await load(
				ctx,
				scripted({
					describePostOptions: async (_ctx, _ref, cred) => {
						seen = (cred.secret as { accessToken: string }).accessToken;
						return FIELDS;
					},
				}),
			);
			expect(seen).toBe("fake-at-secret-token");
		});
	});

	it.each([
		[
			"a permanent error",
			new PermanentError({ message: "m", userMessage: "Not for you." }),
			(_handle: string) => ({ state: "blocked", message: "Not for you." }),
		],
		[
			"a reconnect error",
			new ReconnectNeededError({ message: "m" }),
			(handle: string) => ({
				state: "reconnect",
				message: `Reconnect Fake (${handle}) first.`,
			}),
		],
		[
			"a retryable error",
			new RetryableError({ message: "m" }),
			(handle: string) => ({
				state: "retry",
				message: `Could not load the options for ${handle}.`,
			}),
		],
		[
			"an unknown error",
			new Error("boom"),
			(handle: string) => ({
				state: "retry",
				message: `Could not load the options for ${handle}.`,
			}),
		],
	])(
		"maps %s to a state with a user message",
		async (_name, error, expected) => {
			const ctx = await setup();
			await users.inRequest(async () => {
				const result = await load(
					ctx,
					scripted({
						describePostOptions: async () => {
							throw error;
						},
					}),
				);
				expect(result).toEqual(expected(ctx.channel.handle));
				expect(JSON.stringify(result)).not.toContain("boom");
			});
		},
	);

	it("blocks a channel of another workspace without calling the platform", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			let called = false;
			const result = await load(
				{ workspaceId: ctx.otherWorkspaceId, channel: ctx.channel },
				scripted({
					describePostOptions: async () => {
						called = true;
						return FIELDS;
					},
				}),
			);
			expect(result).toEqual({
				state: "blocked",
				message: "This account is not connected.",
			});
			expect(called).toBe(false);
		});
	});

	it("blocks ids that are not uuids", async () => {
		const result = await getPostOptions(
			{ workspaceId: "x", channelId: "y" },
			{
				env,
				keyRing: await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY }),
			},
		);
		expect(result).toEqual({
			state: "blocked",
			message: "This account is not connected.",
		});
	});
});

describe("checkPostOptions", () => {
	const privacy: PostOptionField = {
		type: "select",
		id: "privacy",
		label: "Privacy",
		choices: [
			{ value: "public", label: "Public" },
			{ value: "only-me", label: "Only me" },
		],
	};
	const commercial: PostOptionField = {
		type: "boolean",
		id: "commercial",
		label: "Commercial",
	};
	const brand: PostOptionField = {
		type: "text",
		id: "brand",
		label: "Brand",
		showWhen: { field: "commercial", equals: true },
	};
	const rule = z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
		if (value.commercial === true && value.privacy === "only-me") {
			ctx.addIssue({
				code: "custom",
				path: ["privacy"],
				message: "Branded content cannot be private.",
			});
		}
	});

	const run = (
		ctx: { workspaceId: string; channel: { id: string } },
		fields: PostOptionField[],
		values: Record<string, string | boolean>,
		schema: z.ZodType,
	) =>
		checkPostOptions(
			{
				workspaceId: ctx.workspaceId,
				channelId: ctx.channel.id,
				fields,
				values,
			},
			{ env, adapterOf: scripted({ postOptionsSchema: () => schema }) },
		);

	it("returns each schema message under its field id and path-less messages as general", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const schema = z.record(z.string(), z.unknown()).superRefine((_v, c) => {
				c.addIssue({
					code: "custom",
					path: ["title"],
					message: "Enter a title.",
				});
				c.addIssue({ code: "custom", path: ["title"], message: "Second." });
				c.addIssue({
					code: "custom",
					path: ["brand"],
					message: "Enter a brand.",
				});
				c.addIssue({ code: "custom", path: [], message: "Whole form." });
			});
			const result = await run(ctx, FIELDS, {}, schema);
			expect(result.errors).toEqual({
				title: "Enter a title.",
				brand: "Enter a brand.",
			});
			expect(result.general).toEqual(["Whole form."]);
		});
	});

	it("removes the values of hidden fields before the schema runs", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const strict = z.strictObject({
				commercial: z.boolean(),
				brand: z.string().optional(),
			});
			const result = await run(
				ctx,
				[commercial, brand],
				{ commercial: false, brand: "Stale" },
				strict,
			);
			expect(result).toEqual({ errors: {}, general: [], disabledChoices: {} });
			const shown = await run(
				ctx,
				[commercial, brand],
				{ commercial: true, brand: "Acme" },
				strict,
			);
			expect(shown.errors).toEqual({});
		});
	});

	it("disables the choice that the schema refuses next to the current values", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const conflicting = await run(
				ctx,
				[privacy, commercial],
				{ commercial: true, privacy: "public" },
				rule,
			);
			expect(conflicting.errors).toEqual({});
			expect(conflicting.disabledChoices).toEqual({
				privacy: { "only-me": "Branded content cannot be private." },
			});
			const free = await run(
				ctx,
				[privacy, commercial],
				{ commercial: false, privacy: "public" },
				rule,
			);
			expect(free.disabledChoices).toEqual({});
		});
	});

	it("marks the select's own current value as an error and a disabled choice together", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const result = await run(
				ctx,
				[privacy, commercial],
				{ commercial: true, privacy: "only-me" },
				rule,
			);
			expect(result.errors).toEqual({
				privacy: "Branded content cannot be private.",
			});
			expect(result.disabledChoices.privacy).toEqual({
				"only-me": "Branded content cannot be private.",
			});
		});
	});

	it("does not disable a choice for an error on another field", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const schema = z.record(z.string(), z.unknown()).superRefine((v, c) => {
				if (v.privacy === "only-me") {
					c.addIssue({
						code: "custom",
						path: ["title"],
						message: "Title clash.",
					});
					c.addIssue({ code: "custom", path: [], message: "General clash." });
				}
			});
			const result = await run(
				ctx,
				[privacy, ...FIELDS],
				{ privacy: "public" },
				schema,
			);
			expect(result.disabledChoices).toEqual({});
			expect(result.errors).toEqual({});
		});
	});

	it("does not try the choices of a hidden select", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const hiddenSelect: PostOptionField = {
				...privacy,
				showWhen: { field: "commercial", equals: true },
			};
			const result = await run(
				ctx,
				[commercial, hiddenSelect],
				{ commercial: false },
				z.record(z.string(), z.unknown()).superRefine((v, c) => {
					if (v.privacy !== undefined)
						c.addIssue({ code: "custom", path: ["privacy"], message: "no" });
				}),
			);
			expect(result.disabledChoices).toEqual({});
		});
	});

	it("reports the channel of another workspace as not connected", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const result = await run(
				{ workspaceId: ctx.otherWorkspaceId, channel: ctx.channel },
				FIELDS,
				{},
				z.record(z.string(), z.unknown()),
			);
			expect(result).toEqual({
				errors: {},
				general: ["This account is not connected."],
				disabledChoices: {},
			});
		});
	});

	it("refuses a field list the server cannot trust", async () => {
		const ctx = await sharedSetup();
		await users.inRequest(async () => {
			const result = await run(
				ctx,
				[{ type: "slider", id: "x", label: "X" } as unknown as PostOptionField],
				{},
				z.record(z.string(), z.unknown()),
			);
			expect(result.general).toEqual(["These options are not valid."]);
		});
	});
});
