import { env } from "cloudflare:workers";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { failingFetch } from "../../../testing";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { getBufferPost } from "./buffer-post-store";
import { buildCreatePostInput, CUSTOM_SCHEDULE_DELAY_MS } from "./create-post";
import {
	createFakeBuffer,
	FAKE_BUFFER_POST_ID,
	FAKE_BUFFER_POST_LINK,
	type FakeBufferOptions,
} from "./fake-buffer-http";
import {
	MAX_STATUS_CALLS,
	NOT_PUBLISHED_AFTER_6_HOURS,
	STATUS_WAIT_MINUTES,
} from "./status";
import {
	bufferPublishInput,
	bufferSecret,
	fakeVideoSource,
	recordingCtx,
	seedPublishTarget,
	TEST_PUBLIC_URL,
	testBufferAdapter,
} from "./test-support";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const secret = bufferSecret();

function fakeOf(options: FakeBufferOptions = {}) {
	return createFakeBuffer({
		knownAccessTokens: [secret.accessToken],
		...options,
	});
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	return undefined;
}

const YOUTUBE_OPTIONS = {
	title: "My video",
	privacy: "unlisted",
	madeForKids: "no",
	type: "short",
};

/** Runs `fn` with a real workspace, credential and channel of `platform`, and a publish input for them. */
async function withTarget<T>(
	platform: "x" | "youtube" | "tiktok",
	options: unknown,
	fn: (target: {
		workspaceId: string;
		input: ReturnType<typeof bufferPublishInput>;
		cred: Awaited<ReturnType<typeof seedPublishTarget>>["cred"];
	}) => Promise<T>,
): Promise<T> {
	return users.inRequest(async () => {
		const target = await seedPublishTarget(users, platform);
		const channel = {
			...target.channel,
			vendorChannelId: "buffer-channel-1",
		};
		const input = bufferPublishInput(undefined, {
			channel,
			caption: "A caption",
			options,
		});
		return fn({
			workspaceId: target.workspaceId,
			input,
			cred: { ...target.cred, secret },
		});
	});
}

describe("publish through Buffer", () => {
	it("creates one YouTube post, records it, waits 1 then 2 minutes and ends on sent", async () => {
		await withTarget("youtube", YOUTUBE_OPTIONS, async (target) => {
			const fake = fakeOf({
				postAnswers: [
					{ status: "scheduled" },
					{ status: "sending" },
					{ status: "sent", externalLink: FAKE_BUFFER_POST_LINK },
				],
			});
			const run = recordingCtx(fake.fetch);
			const result = await testBufferAdapter.publish(
				run.ctx,
				target.input,
				target.cred,
			);

			expect(result).toEqual({
				externalPostId: FAKE_BUFFER_POST_ID,
				url: FAKE_BUFFER_POST_LINK,
			});
			const creates = fake.calls.filter(
				(call) => call.operation === "CreatePost",
			);
			expect(creates).toHaveLength(1);
			expect(creates[0]?.variables).toEqual({
				input: {
					channelId: "buffer-channel-1",
					mode: "shareNow",
					schedulingType: "automatic",
					needsApproval: false,
					text: "A caption",
					assets: [{ video: { url: TEST_PUBLIC_URL } }],
					metadata: {
						youtube: {
							title: "My video",
							privacy: "unlisted",
							madeForKids: false,
							categoryId: "22",
						},
					},
				},
			});
			expect(run.sleeps).toEqual([
				{ name: "status wait 1", seconds: 60 },
				{ name: "status wait 2", seconds: 120 },
				{ name: "status wait 3", seconds: 300 },
			]);
			expect(run.steps.map((step) => step.name)).toEqual([
				"create",
				"status 1",
				"status 2",
				"status 3",
			]);
			expect(
				await getBufferPost(target.workspaceId, FAKE_BUFFER_POST_ID),
			).toMatchObject({
				status: "sent",
				channelId: target.input.channel.id,
				credentialId: target.cred.credentialId,
			});
			expect(Object.fromEntries(run.saved)).toEqual({
				create: JSON.stringify({ bufferPostId: FAKE_BUFFER_POST_ID }),
				"status 1": JSON.stringify({ state: "waiting" }),
				"status 2": JSON.stringify({ state: "waiting" }),
				"status 3": JSON.stringify({
					state: "sent",
					url: FAKE_BUFFER_POST_LINK,
				}),
			});
		});
	});

	it("sends madeForKids true and TikTok's AI flag", async () => {
		await withTarget(
			"youtube",
			{ ...YOUTUBE_OPTIONS, privacy: "public", madeForKids: "yes" },
			async (target) => {
				const fake = fakeOf();
				await testBufferAdapter.publish(
					recordingCtx(fake.fetch).ctx,
					target.input,
					target.cred,
				);
				expect(fake.calls[0]?.variables).toMatchObject({
					input: {
						metadata: { youtube: { privacy: "public", madeForKids: true } },
					},
				});
			},
		);
		await withTarget("tiktok", { isAiGenerated: true }, async (target) => {
			const fake = fakeOf();
			await testBufferAdapter.publish(
				recordingCtx(fake.fetch).ctx,
				target.input,
				target.cred,
			);
			expect(fake.calls[0]?.variables).toMatchObject({
				input: { metadata: { tiktok: { isAiGenerated: true } } },
			});
		});
	});

	it("waits 1, 2, 5, 10, 20, then 30 minutes, and stops after 15 polls with the 6-hour sentence", async () => {
		await withTarget("x", {}, async (target) => {
			const fake = fakeOf({ postAnswers: [{ status: "scheduled" }] });
			const run = recordingCtx(fake.fetch);
			const error = await failureOf(() =>
				testBufferAdapter.publish(run.ctx, target.input, target.cred),
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(
				NOT_PUBLISHED_AFTER_6_HOURS,
			);
			expect(NOT_PUBLISHED_AFTER_6_HOURS).toBe(
				"Buffer has not published this post after 6 hours. Check Buffer.",
			);
			expect(MAX_STATUS_CALLS).toBe(15);
			expect(run.sleeps.map((sleep) => sleep.seconds / 60)).toEqual([
				...STATUS_WAIT_MINUTES,
			]);
			expect(run.sleeps.map((sleep) => sleep.seconds / 60).slice(0, 7)).toEqual(
				[1, 2, 5, 10, 20, 30, 30],
			);
			expect(
				fake.calls.filter((call) => call.operation === "Post"),
			).toHaveLength(15);
			expect(
				fake.calls.filter((call) => call.operation === "CreatePost"),
			).toHaveLength(1);
			expect(
				(await getBufferPost(target.workspaceId, FAKE_BUFFER_POST_ID))?.status,
			).toBe("error");
			expect(run.saved.get("status end")).toBe(
				JSON.stringify({ marked: true }),
			);
		});
	});

	it("a publicUrl failure before the send is not an unknown outcome", async () => {
		await withTarget("x", {}, async (target) => {
			const input = {
				...target.input,
				video: fakeVideoSource(undefined, {
					publicUrl: async () => {
						throw new Error("storage down");
					},
				}),
			};
			const fake = fakeOf();
			const error = await failureOf(() =>
				testBufferAdapter.publish(
					recordingCtx(fake.fetch).ctx,
					input,
					target.cred,
				),
			);
			expect(error).toBeInstanceOf(RetryableError);
			expect(fake.calls).toHaveLength(0);
		});
	});

	it("gives Buffer's text and marks the row error when the status is error", async () => {
		await withTarget("x", {}, async (target) => {
			const fake = fakeOf({
				postAnswers: [
					{ status: "sending" },
					{ status: "error", error: { message: "The video is too long." } },
				],
			});
			const error = await failureOf(() =>
				testBufferAdapter.publish(
					recordingCtx(fake.fetch).ctx,
					target.input,
					target.cred,
				),
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(
				"The video is too long.",
			);
			expect(
				(await getBufferPost(target.workspaceId, FAKE_BUFFER_POST_ID))?.status,
			).toBe("error");
		});
	});

	it("fails with a sentence when Buffer no longer has the post", async () => {
		await withTarget("x", {}, async (target) => {
			const fake = fakeOf({ postAnswers: [{ status: "x", missing: true }] });
			const error = await failureOf(() =>
				testBufferAdapter.publish(
					recordingCtx(fake.fetch).ctx,
					target.input,
					target.cred,
				),
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect(
				(await getBufferPost(target.workspaceId, FAKE_BUFFER_POST_ID))?.status,
			).toBe("error");
		});
	});

	it("makes no second create when the saved step results are replayed", async () => {
		await withTarget("x", {}, async (target) => {
			const fake = fakeOf({
				postAnswers: [
					{ status: "scheduled" },
					{ status: "sent", externalLink: FAKE_BUFFER_POST_LINK },
				],
			});
			const first = recordingCtx(fake.fetch);
			const failed = await failureOf(async () => {
				const ctx = {
					...first.ctx,
					sleep: async (name: string, seconds: number) => {
						first.sleeps.push({ name, seconds });
						if (name === "status wait 2") throw new Error("job restarted");
					},
				};
				return testBufferAdapter.publish(ctx, target.input, target.cred);
			});
			expect((failed as Error).message).toBe("job restarted");

			const second = recordingCtx(fake.fetch, { saved: first.saved });
			const result = await testBufferAdapter.publish(
				second.ctx,
				target.input,
				target.cred,
			);
			expect(result.url).toBe(FAKE_BUFFER_POST_LINK);
			expect(
				fake.calls.filter((call) => call.operation === "CreatePost"),
			).toHaveLength(1);
			expect(
				second.steps.filter((step) => step.replayed).map((s) => s.name),
			).toEqual(["create", "status 1"]);
		});
	});

	it("asks for a fresh credential inside every token-sending step", async () => {
		await withTarget("x", {}, async (target) => {
			const fake = fakeOf({
				postAnswers: [{ status: "scheduled" }, { status: "sent" }],
			});
			const asked: Array<{ minValidityMs?: number }> = [];
			const run = recordingCtx(fake.fetch, {
				freshCredential: (async (options?: { minValidityMs?: number }) => {
					asked.push(options ?? {});
					return { ...target.cred, secret };
				}) as never,
			});
			await testBufferAdapter.publish(
				run.ctx,
				{
					...target.input,
				},
				{ ...target.cred, secret: bufferSecret({ accessToken: "stale" }) },
			);
			expect(asked).toHaveLength(3);
			for (const entry of asked) {
				expect(entry.minValidityMs).toBeGreaterThan(5 * 60 * 1000);
			}
			expect(
				fake.calls.every(
					(call) => call.authorization === `Bearer ${secret.accessToken}`,
				),
			).toBe(true);
		});
	});

	it("logs neither a token nor the public link", async () => {
		await withTarget("x", {}, async (target) => {
			const fake = fakeOf();
			const run = recordingCtx(fake.fetch);
			await testBufferAdapter.publish(run.ctx, target.input, target.cred);
			const text = JSON.stringify(run.logs);
			expect(text).not.toContain(secret.accessToken);
			expect(text).not.toContain(secret.refreshToken);
			expect(text).not.toContain(TEST_PUBLIC_URL);
			expect(run.logs.map((entry) => entry.event)).toContain(
				"buffer_post_created",
			);
		});
	});

	it("does not call publicUrl when the options are not valid", async () => {
		await withTarget("youtube", { title: "" }, async (target) => {
			let calls = 0;
			const input = {
				...target.input,
				video: fakeVideoSource(undefined, {
					publicUrl: async () => {
						calls += 1;
						return TEST_PUBLIC_URL;
					},
				}),
			};
			const fake = fakeOf();
			const error = await failureOf(() =>
				testBufferAdapter.publish(
					recordingCtx(fake.fetch).ctx,
					input,
					target.cred,
				),
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect(calls).toBe(0);
			expect(fake.calls).toHaveLength(0);
		});
	});
});

describe("create errors", () => {
	it.each([
		["InvalidInputError", "The caption is too long."],
		["LimitReachedError", "You have too many scheduled posts."],
	])(
		"%s is permanent with Buffer's message and leaves no row",
		async (typename, message) => {
			await withTarget("x", {}, async (target) => {
				const fake = fakeOf({ createError: { typename, message } });
				const error = await failureOf(() =>
					testBufferAdapter.publish(
						recordingCtx(fake.fetch).ctx,
						target.input,
						target.cred,
					),
				);
				expect(error).toBeInstanceOf(PermanentError);
				expect((error as PermanentError).userMessage).toBe(message);
				expect(
					await getBufferPost(target.workspaceId, FAKE_BUFFER_POST_ID),
				).toBeNull();
			});
		},
	);

	it("UnauthorizedError is a reconnect", async () => {
		await withTarget("x", {}, async (target) => {
			const fake = fakeOf({
				createError: { typename: "UnauthorizedError", message: "no" },
			});
			const error = await failureOf(() =>
				testBufferAdapter.publish(
					recordingCtx(fake.fetch).ctx,
					target.input,
					target.cred,
				),
			);
			expect(error).toBeInstanceOf(ReconnectNeededError);
		});
	});

	it("a lost answer is an unknown outcome after exactly one request, and the row is never sent", async () => {
		await withTarget("x", {}, async (target) => {
			let requests = 0;
			const run = recordingCtx((async () => {
				requests += 1;
				throw new TypeError("timeout");
			}) as typeof fetch);
			const error = await failureOf(() =>
				testBufferAdapter.publish(run.ctx, target.input, target.cred),
			);
			expect(error).toBeInstanceOf(UnknownOutcomeError);
			expect(requests).toBe(1);
			expect(
				await getBufferPost(target.workspaceId, FAKE_BUFFER_POST_ID),
			).toBeNull();
		});
	});

	it("a database failure after Buffer answered is an unknown outcome", async () => {
		await users.inRequest(async () => {
			const target = await seedPublishTarget(users);
			const input = bufferPublishInput(undefined, {
				channel: { ...target.channel, id: "not-a-uuid" },
			});
			const error = await failureOf(() =>
				testBufferAdapter.publish(recordingCtx(fakeOf().fetch).ctx, input, {
					...target.cred,
					secret,
				}),
			);
			expect(error).toBeInstanceOf(UnknownOutcomeError);
		});
	});

	it("a 429 is retryable with Retry-After and logs the RateLimit values", async () => {
		await withTarget("x", {}, async (target) => {
			const run = recordingCtx(
				(async () =>
					new Response("{}", {
						status: 429,
						headers: {
							"retry-after": "42",
							ratelimit: '"default";r=0;t=42',
							"ratelimit-policy": '"default";q=100;w=900',
						},
					})) as typeof fetch,
			);
			const error = await failureOf(() =>
				testBufferAdapter.publish(run.ctx, target.input, target.cred),
			);
			expect(error).toBeInstanceOf(RetryableError);
			expect((error as RetryableError).retryAfterSeconds).toBe(42);
			expect(run.logs).toContainEqual({
				event: "buffer_rate_limited",
				fields: expect.objectContaining({
					rateLimit: '"default";r=0;t=42',
					rateLimitPolicy: '"default";q=100;w=900',
				}),
			});
		});
	});
});

describe("per-step error table", () => {
	const table: Array<{
		failure: Parameters<typeof failingFetch>[0];
		create: new (...args: never[]) => Error;
		status: new (...args: never[]) => Error;
	}> = [
		{ failure: "network", create: UnknownOutcomeError, status: RetryableError },
		{
			failure: "server_error",
			create: UnknownOutcomeError,
			status: RetryableError,
		},
		{ failure: "rate_limited", create: RetryableError, status: RetryableError },
		{
			failure: "unauthorized",
			create: ReconnectNeededError,
			status: ReconnectNeededError,
		},
		{ failure: "client_error", create: PermanentError, status: PermanentError },
	];

	it.each(table)("$failure", async ({ failure, create, status }) => {
		await withTarget("x", {}, async (target) => {
			const createError = await failureOf(() =>
				testBufferAdapter.publish(
					recordingCtx(failingFetch(failure)).ctx,
					target.input,
					target.cred,
				),
			);
			expect(createError).toBeInstanceOf(create);

			const fake = fakeOf();
			const failOnPost: typeof fetch = async (input, init) => {
				const request = new Request(input, init);
				const body = await request.clone().text();
				return body.includes('"operationName":"Post"')
					? failingFetch(failure)(input, init)
					: fake.fetch(request);
			};
			const statusError = await failureOf(() =>
				testBufferAdapter.publish(
					recordingCtx(failOnPost).ctx,
					target.input,
					target.cred,
				),
			);
			expect(statusError).toBeInstanceOf(status);
		});
	});
});

describe("the post input", () => {
	const channel = bufferPublishInput().channel;

	it("uses customScheduled with a due time one minute ahead when the fallback is on", () => {
		const now = new Date("2026-12-14T10:00:00.000Z");
		const base = {
			channel,
			caption: "hi",
			metadata: undefined,
			url: TEST_PUBLIC_URL,
			now,
		};
		expect(
			buildCreatePostInput({ ...base, customSchedule: true }),
		).toMatchObject({
			mode: "customScheduled",
			dueAt: new Date(now.getTime() + CUSTOM_SCHEDULE_DELAY_MS).toISOString(),
		});
		const off = buildCreatePostInput(base);
		expect(off.mode).toBe("shareNow");
		expect("dueAt" in off).toBe(false);
	});
});
