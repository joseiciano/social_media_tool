import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { youtubeAdapter } from "./adapter";
import { LONG_UPLOAD_LIMIT_TEXT, VERIFY_URL } from "./channel-status";
import { createFakeGoogle, FAKE_CHANNEL_1 } from "./fake-google";
import { createFakeUploadServer } from "./fake-upload-server";
import { publish } from "./publish";
import {
	fakeVideoSource,
	youtubeChannel,
	youtubeCred,
	youtubeCtx,
	youtubePublishInput,
	youtubeSecret,
} from "./test-support";

function google(longUploadsStatus?: string) {
	return createFakeGoogle({
		otherTokens: FAKE_CHANNEL_1,
		...(longUploadsStatus ? { longUploadsStatus } : {}),
	});
}

function routed(
	g: { fetch: typeof fetch },
	uploads = createFakeUploadServer(),
) {
	const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		return new URL(request.url).pathname.startsWith("/upload/")
			? uploads.fetch(request)
			: g.fetch(request);
	}) as typeof fetch;
	return { fetch: fetchFn, uploads };
}

async function failureOf(call: Promise<unknown>): Promise<unknown> {
	try {
		await call;
	} catch (error) {
		return error;
	}
	return undefined;
}

const SECONDS = (minutes: number) => minutes * 60;

function describeWith(fetchFn: typeof fetch) {
	return youtubeAdapter.describePostOptions(
		youtubeCtx({ fetch: fetchFn }),
		youtubeChannel,
		youtubeCred({ secret: youtubeSecret() }),
	);
}

describe("describePostOptions notice", () => {
	it.each([
		["disallowed", true],
		["eligible", true],
		["allowed", false],
		[undefined, false],
	])("longUploadsStatus %s gives a notice: %s", async (status, notice) => {
		const fields = await describeWith(google(status).fetch);
		const found = fields.find((field) => field.type === "notice");
		expect(Boolean(found)).toBe(notice);
		if (found?.type === "notice") {
			expect(found.placement).toBe("section");
			expect(found.text).toBe(LONG_UPLOAD_LIMIT_TEXT);
			expect(found.links).toEqual([
				{ text: "Verify your channel", href: VERIFY_URL },
			]);
		}
		expect(fields.filter((field) => field.type !== "notice")).toHaveLength(4);
	});

	it("maps a 401 to ReconnectNeededError and a 5xx to RetryableError", async () => {
		const status = (code: number) =>
			describeWith(
				createFakeGoogle({ channelsFailure: { status: code } }).fetch,
			);
		expect(await failureOf(status(401))).toBeInstanceOf(ReconnectNeededError);
		expect(await failureOf(status(503))).toBeInstanceOf(RetryableError);
	});
});

describe("publish check step", () => {
	const run = (
		g: { fetch: typeof fetch },
		input: ReturnType<typeof youtubePublishInput>,
	) => {
		const world = routed(g);
		const steps: string[] = [];
		const result = publish(
			youtubeCtx({
				fetch: world.fetch,
				step: (name, fn) => {
					steps.push(name);
					return fn();
				},
			}),
			input,
			youtubeCred(),
		);
		return { result, steps, world };
	};
	const video = (minutes: number) =>
		fakeVideoSource(new Uint8Array(10), {
			durationSeconds: SECONDS(minutes),
		});

	it("refuses a 16-minute video on a limited channel before any upload call", async () => {
		const { result, steps, world } = run(
			google("disallowed"),
			youtubePublishInput("k", { video: video(16) }),
		);
		const error = await failureOf(result);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(LONG_UPLOAD_LIMIT_TEXT);
		expect(steps).toEqual(["check"]);
		expect(world.uploads.calls).toHaveLength(0);
	});

	it("lets a 14-minute video through on a limited channel", async () => {
		const { result, steps } = run(
			google("disallowed"),
			youtubePublishInput("k", { video: video(14) }),
		);
		await result;
		expect(steps[0]).toBe("check");
		expect(steps[1]).toBe("start upload");
	});

	it("lets a 16-minute video through on a verified channel and when the field is absent", async () => {
		for (const status of ["allowed", undefined]) {
			const { result } = run(
				google(status),
				youtubePublishInput("k", { video: video(16) }),
			);
			await result;
		}
	});

	it.each(["a < b", "a > b"])(
		"refuses caption %j before any upload call and never changes it",
		async (caption) => {
			const { result, steps, world } = run(
				google(),
				youtubePublishInput("k", { caption }),
			);
			const error = await failureOf(result);
			expect(error).toBeInstanceOf(PermanentError);
			expect((error as PermanentError).userMessage).toBe(
				"YouTube does not accept < or > in the description. Remove them and schedule again.",
			);
			expect(steps).toEqual(["check"]);
			expect(world.uploads.calls).toHaveLength(0);
		},
	);

	it("maps the status read: 401 reconnect, 503 retryable", async () => {
		for (const [code, type] of [
			[401, ReconnectNeededError],
			[503, RetryableError],
		] as const) {
			const { result } = run(
				createFakeGoogle({ channelsFailure: { status: code } }),
				youtubePublishInput("k", { video: video(20) }),
			);
			expect(await failureOf(result)).toBeInstanceOf(type);
		}
	});
});
