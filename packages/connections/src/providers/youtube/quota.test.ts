import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { RetryableError } from "../../errors";
import { bindPublishCtx } from "../../publish-ctx";
import { createFakeUploadServer, FAKE_VIDEO_ID } from "./fake-upload-server";
import { publish } from "./publish";
import {
	pacificDate,
	QUOTA_WAIT_MESSAGE,
	secondsUntilPacificMidnight,
} from "./quota";
import {
	streamedVideoSource,
	youtubeCred,
	youtubeCtx,
	youtubePublishInput,
} from "./test-support";

const HOUR = 3600;

describe("secondsUntilPacificMidnight", () => {
	const cases: [string, string, number][] = [
		["a winter morning (PST)", "2026-01-15T12:00:00Z", 20 * HOUR],
		["a summer morning (PDT)", "2026-07-15T12:00:00Z", 19 * HOUR],
		["midnight itself waits a whole day", "2026-01-15T08:00:00Z", 24 * HOUR],
		["one second before midnight", "2026-01-16T07:59:59Z", 1],
		[
			"half a second before midnight rounds up to 1",
			"2026-01-16T07:59:59.500Z",
			1,
		],
		["spring forward day (23 hours long)", "2026-03-08T08:00:00Z", 23 * HOUR],
		["spring forward day, after the change", "2026-03-08T12:00:00Z", 19 * HOUR],
		["the day before spring forward", "2026-03-07T20:00:00Z", 12 * HOUR],
		["fall back day (25 hours long)", "2026-11-01T07:00:00Z", 25 * HOUR],
		["fall back day, after the change", "2026-11-01T12:00:00Z", 20 * HOUR],
		["the day before fall back", "2026-10-31T20:00:00Z", 11 * HOUR],
	];

	it.each(cases)("%s", (_name, at, seconds) => {
		expect(secondsUntilPacificMidnight(new Date(at))).toBe(seconds);
	});

	it("names the Pacific date, not the UTC date", () => {
		expect(pacificDate(new Date("2026-01-16T03:00:00Z"))).toBe("2026-01-15");
		expect(pacificDate(new Date("2026-07-16T07:00:00Z"))).toBe("2026-07-16");
	});
});

const quota = (reason: string) => () =>
	Response.json({ error: { errors: [{ reason }] } }, { status: 403 });

const NOW = new Date("2026-07-15T12:00:00Z");
const BUCKET = "2026-07-15";
const KEY = `youtube:uploads:${BUCKET}`;

type Line = { msg: string; fields: Record<string, unknown> };

function harness(server: ReturnType<typeof createFakeUploadServer>) {
	const lines: Line[] = [];
	const ctx = youtubeCtx({
		fetch: server.fetch,
		now: () => NOW,
		log: (msg, fields) => lines.push({ msg, fields: fields ?? {} }),
	});
	return { ctx, lines };
}

const run = (ctx: ReturnType<typeof youtubeCtx>) =>
	publish(
		ctx,
		youtubePublishInput("key", { video: streamedVideoSource(1024 * 1024) }),
		youtubeCred(),
	);

beforeEach(async () => {
	await env.HEARTBEAT_KV.delete(KEY);
});

describe("a daily quota refusal", () => {
	it.each(["quotaExceeded", "uploadLimitExceeded"])(
		"%s on start upload waits until Pacific midnight and logs the day's uploads",
		async (reason) => {
			await env.HEARTBEAT_KV.put(KEY, "7");
			const { ctx, lines } = harness(
				createFakeUploadServer({ fail: { start: quota(reason) } }),
			);

			const error = await run(ctx).catch((e: unknown) => e);

			expect(error).toBeInstanceOf(RetryableError);
			expect(error).toMatchObject({
				message: QUOTA_WAIT_MESSAGE,
				retryAfterSeconds: 19 * HOUR,
			});
			expect(lines).toEqual([
				{
					msg: "youtube_quota_error",
					fields: { quotaBucket: BUCKET, projectUploadsToday: 7 },
				},
			]);
			expect(await env.HEARTBEAT_KV.get(KEY)).toBe("7");
		},
	);

	it("a quota 403 on a part also waits until midnight", async () => {
		const { ctx, lines } = harness(
			createFakeUploadServer({ fail: { status: quota("quotaExceeded") } }),
		);
		const error = await run(ctx).catch((e: unknown) => e);
		expect(error).toMatchObject({ retryAfterSeconds: 19 * HOUR });
		expect(lines.map((line) => line.msg)).toEqual([
			"youtube_upload_started",
			"youtube_quota_error",
		]);
	});

	it("another 403 is not a quota wait and logs no quota error", async () => {
		const { ctx, lines } = harness(
			createFakeUploadServer({ fail: { start: quota("forbidden") } }),
		);
		const error = await run(ctx).catch((e: unknown) => e);
		expect(error).toMatchObject({ name: "ReconnectNeededError" });
		expect(lines).toEqual([]);
	});

	it("a quota error with a broken KV still waits", async () => {
		const { ctx } = harness(
			createFakeUploadServer({ fail: { start: quota("quotaExceeded") } }),
		);
		const broken = {
			...ctx,
			env: {
				...ctx.env,
				HEARTBEAT_KV: {
					get: () => Promise.reject(new Error("kv down")),
					put: () => Promise.reject(new Error("kv down")),
				},
			} as unknown as Env,
		};
		const error = await run(broken).catch((e: unknown) => e);
		expect(error).toMatchObject({ retryAfterSeconds: 19 * HOUR });
	});
});

describe("the upload counter", () => {
	it("counts each started session once per Pacific date and logs it", async () => {
		const { ctx, lines } = harness(createFakeUploadServer());

		await run(ctx);
		await run(ctx);

		expect(lines).toEqual([
			{
				msg: "youtube_upload_started",
				fields: { quotaBucket: BUCKET, projectUploadsToday: 1 },
			},
			{
				msg: "youtube_upload_started",
				fields: { quotaBucket: BUCKET, projectUploadsToday: 2 },
			},
		]);
		expect(await env.HEARTBEAT_KV.get(KEY)).toBe("2");
	});

	it("starts again at 1 on the next Pacific date", async () => {
		const server = createFakeUploadServer();
		const lines: Line[] = [];
		const at = (iso: string) =>
			youtubeCtx({
				fetch: server.fetch,
				now: () => new Date(iso),
				log: (msg, fields) => lines.push({ msg, fields: fields ?? {} }),
			});
		await env.HEARTBEAT_KV.put(KEY, "5");

		await run(at("2026-07-16T08:00:00Z"));

		expect(lines[0]?.fields).toEqual({
			quotaBucket: "2026-07-16",
			projectUploadsToday: 1,
		});
		await env.HEARTBEAT_KV.delete("youtube:uploads:2026-07-16");
	});

	it("never puts a token or the session URI in a log line", async () => {
		const server = createFakeUploadServer();
		const { ctx, lines } = harness(server);
		await run(ctx);
		const text = JSON.stringify(lines);
		expect(text).not.toContain("fake-session");
		expect(text).not.toContain("fake-access-token");
	});
});

describe("a job that meets the daily limit", () => {
	it("sleeps until midnight, starts again and creates one video", async () => {
		let starts = 0;
		const server = createFakeUploadServer({
			fail: {
				start: () =>
					starts++ === 0 ? quota("uploadLimitExceeded")() : undefined,
			},
		});
		const sleeps: { name: string; duration: unknown }[] = [];
		const stepNames: string[] = [];
		const lines: string[] = [];
		const job = {
			log: (msg: string) => lines.push(msg),
			step: (async (name: string, callback: () => Promise<unknown>) => {
				stepNames.push(name);
				return callback();
			}) as never,
			sleep: async (name: string, duration: unknown) => {
				sleeps.push({ name, duration });
			},
		};
		const ctx = bindPublishCtx(
			{
				env: env as unknown as Env,
				fetch: server.fetch,
				log: () => undefined,
				now: () => NOW,
			},
			job as never,
		);

		const result = await publish(
			ctx,
			youtubePublishInput("key", { video: streamedVideoSource(1024 * 1024) }),
			youtubeCred(),
		);

		expect(sleeps).toEqual([
			{ name: "start upload wait 1", duration: `${19 * HOUR} seconds` },
		]);
		expect(stepNames.slice(0, 3)).toEqual([
			"check",
			"start upload",
			"start upload #2",
		]);
		expect(lines).toContain("vendor_wait");
		expect(server.videos()).toBe(1);
		expect(result.externalPostId).toBe(FAKE_VIDEO_ID);
	});
});
