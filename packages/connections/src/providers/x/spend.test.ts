import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { PublishCtx } from "../../contract/types";
import { PermanentError, RetryableError } from "../../errors";
import { completeAuthorization } from "./oauth";
import {
	limitOf,
	monthOf,
	nextMonthText,
	secondsUntilNextMonth,
	X_PRICES,
} from "./spend";
import { xCtx } from "./test-support";
import { callX, callXIgnoringBody, TOKEN_URL, USERS_ME_URL } from "./x-api";

const KV = env.HEARTBEAT_KV;
const DEC = new Date("2026-12-10T12:00:00Z");
const KEY = "x-spend:2026-12";
const POST_URL = "https://api.x.com/2/tweets";
const ANY = z.unknown();

type Scripted = {
	ctx: PublishCtx;
	logs: Array<{ msg: string; fields?: Record<string, unknown> }>;
	calls: () => number;
	setNow: (at: Date) => void;
};

function scripted(
	options: {
		now?: Date;
		limit?: string;
		answer?: (url: string) => Response;
	} = {},
): Scripted {
	let now = options.now ?? DEC;
	let count = 0;
	const logs: Scripted["logs"] = [];
	const ctx = xCtx({
		env: {
			...env,
			...(options.limit !== undefined
				? { X_MONTHLY_LIMIT_USD: options.limit }
				: {}),
		},
		now: () => now,
		log: (msg, fields) => logs.push({ msg, fields }),
		fetch: (async (input: RequestInfo | URL) => {
			count += 1;
			const url = (input as Request).url;
			return options.answer?.(url) ?? Response.json({ data: {} });
		}) as typeof fetch,
	});
	return {
		ctx,
		logs,
		calls: () => count,
		setNow: (at) => {
			now = at;
		},
	};
}

const spent = async (key = KEY) => Number((await KV.get(key)) ?? 0);

async function clear() {
	for (const month of ["2026-11", "2026-12", "2027-01"]) {
		await KV.delete(`x-spend:${month}`);
		for (const percent of [50, 80, 100]) {
			await KV.delete(`x-spend-logged:${month}:${percent}`);
		}
	}
}
beforeEach(clear);
afterEach(clear);

describe("month and limit helpers", () => {
	it("names the UTC month and flips at UTC midnight", () => {
		expect(monthOf(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
		expect(monthOf(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
	});

	it("names the first day of next month, December to January included", () => {
		expect(nextMonthText(DEC)).toBe("January 1, 2027");
		expect(nextMonthText(new Date("2026-02-28T00:00:00Z"))).toBe(
			"March 1, 2026",
		);
		expect(secondsUntilNextMonth(new Date("2026-12-31T23:59:00Z"))).toBe(60);
	});

	it("reads the limit, and logs a bad value once", () => {
		expect(limitOf(scripted().ctx)).toBe(25000);
		expect(limitOf(scripted({ limit: "10" }).ctx)).toBe(10000);
		expect(limitOf(scripted({ limit: "" }).ctx)).toBe(25000);
		const bad = scripted({ limit: "abc" });
		expect(limitOf(bad.ctx)).toBe(25000);
		expect(limitOf(bad.ctx)).toBe(25000);
		expect(bad.logs.map((l) => l.msg)).toEqual(["x_limit_invalid"]);
		const negative = scripted({ limit: "-1" });
		expect(limitOf(negative.ctx)).toBe(25000);
		expect(negative.logs.map((l) => l.msg)).toEqual(["x_limit_invalid"]);
	});
});

describe("the counter", () => {
	it("adds the price of each priced call", async () => {
		const x = scripted();
		await callX(x.ctx, { url: USERS_ME_URL, cost: { item: "user_read" } }, ANY);
		expect(await spent()).toBe(X_PRICES.user_read);
		await callX(
			x.ctx,
			{ url: POST_URL, method: "POST", cost: { item: "post_create" } },
			ANY,
		);
		expect(await spent()).toBe(25);
		await callX(
			x.ctx,
			{ url: POST_URL, cost: { item: "post_read", units: 3 } },
			ANY,
		);
		expect(await spent()).toBe(40);
	});

	it("adds nothing for an unpriced call or a call that fails before X answers", async () => {
		const x = scripted();
		await callX(x.ctx, { url: USERS_ME_URL }, ANY);
		await callXIgnoringBody(x.ctx, { url: USERS_ME_URL });
		expect(await KV.get(KEY)).toBeNull();
		const down = xCtx({
			now: () => DEC,
			fetch: (async () => {
				throw new TypeError("fetch failed");
			}) as typeof fetch,
		});
		await expect(
			callX(down, { url: USERS_ME_URL, cost: { item: "user_read" } }, ANY),
		).rejects.toBeInstanceOf(RetryableError);
		expect(await KV.get(KEY)).toBeNull();
	});

	it("adds nothing when X answers with an error", async () => {
		const x = scripted({ answer: () => new Response("{}", { status: 500 }) });
		await expect(
			callX(x.ctx, { url: USERS_ME_URL, cost: { item: "user_read" } }, ANY),
		).rejects.toBeInstanceOf(RetryableError);
		expect(await KV.get(KEY)).toBeNull();
	});

	it("counts a call that needs no body, and starts each month at 0", async () => {
		const x = scripted();
		await callXIgnoringBody(x.ctx, {
			url: POST_URL,
			cost: { item: "post_create" },
		});
		expect(await spent()).toBe(15);
		x.setNow(new Date("2027-01-01T00:00:00Z"));
		await callX(x.ctx, { url: USERS_ME_URL, cost: { item: "user_read" } }, ANY);
		expect(await spent("x-spend:2027-01")).toBe(10);
		expect(await spent()).toBe(15);
	});

	it("keeps a counter that expires", async () => {
		const x = scripted();
		await callX(x.ctx, { url: USERS_ME_URL, cost: { item: "user_read" } }, ANY);
		const listed = await KV.list({ prefix: "x-spend:" });
		expect(listed.keys.find((k) => k.name === KEY)?.expiration).toBeGreaterThan(
			DEC.getTime() / 1000,
		);
	});
});

describe("the limit", () => {
	it("stops a post call at 100% with the paused text and sends nothing", async () => {
		await KV.put(KEY, "25000");
		const x = scripted();
		const error = await callX(
			x.ctx,
			{ url: POST_URL, method: "POST", cost: { item: "post_create" } },
			ANY,
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"X posting is paused until January 1, 2027, because this tool's monthly X budget is used up. Use Buffer for this account, or wait.",
		);
		expect(x.calls()).toBe(0);
		expect(await spent()).toBe(25000);
	});

	it("lets a post pass at 24999 and uses X_MONTHLY_LIMIT_USD", async () => {
		await KV.put(KEY, "24999");
		const x = scripted();
		await callX(
			x.ctx,
			{ url: POST_URL, method: "POST", cost: { item: "post_create" } },
			ANY,
		);
		expect(x.calls()).toBe(1);
		const small = scripted({ limit: "10" });
		await KV.put(KEY, "10000");
		await expect(
			callX(small.ctx, { url: POST_URL, cost: { item: "post_create" } }, ANY),
		).rejects.toBeInstanceOf(PermanentError);
		expect(small.calls()).toBe(0);
	});

	it("stops metrics at 80% with the seconds to next month while a post still passes", async () => {
		const x = scripted();
		await KV.put(KEY, "19999");
		await callX(
			x.ctx,
			{ url: POST_URL, cost: { item: "post_read", guard: "metrics" } },
			ANY,
		);
		await KV.put(KEY, "20000");
		const error = await callX(
			x.ctx,
			{ url: POST_URL, cost: { item: "post_read", guard: "metrics" } },
			ANY,
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(RetryableError);
		expect((error as RetryableError).retryAfterSeconds).toBe(
			Math.ceil((Date.UTC(2027, 0, 1) - DEC.getTime()) / 1000),
		);
		const before = x.calls();
		await callX(
			x.ctx,
			{ url: POST_URL, method: "POST", cost: { item: "post_create" } },
			ANY,
		);
		expect(x.calls()).toBe(before + 1);
	});

	it("lets calls through, with a log, when the counter cannot be read", async () => {
		const x = scripted();
		const broken = {
			...x.ctx,
			env: {
				...x.ctx.env,
				HEARTBEAT_KV: {
					get: () => Promise.reject(new Error("kv down")),
					put: () => Promise.reject(new Error("kv down")),
				},
			},
		} as unknown as PublishCtx;
		await callX(broken, { url: POST_URL, cost: { item: "post_create" } }, ANY);
		expect(x.calls()).toBe(1);
	});

	it("stops the sign-in before any request, with the Connecting text", async () => {
		await KV.put(KEY, "25000");
		const x = scripted();
		const error = await completeAuthorization(x.ctx, {
			redirectUri: "https://app.example/connect/x/callback",
			params: new URLSearchParams({ code: "abc" }),
			pending: { verifier: "v".repeat(64) },
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"Connecting to X is paused until January 1, 2027, because this tool's monthly X budget is used up.",
		);
		expect(x.calls()).toBe(0);
	});

	it("counts the connect-time user read", async () => {
		const x = scripted({
			answer: (url) =>
				url === TOKEN_URL
					? Response.json({
							access_token: "a",
							refresh_token: "r",
							expires_in: 7200,
						})
					: Response.json({
							data: { id: "1", name: "N", username: "u" },
						}),
		});
		await completeAuthorization(x.ctx, {
			redirectUri: "https://app.example/connect/x/callback",
			params: new URLSearchParams({ code: "abc" }),
			pending: { verifier: "v".repeat(64) },
		});
		expect(await spent()).toBe(10);
	});
});

describe("threshold logs", () => {
	it("logs 50%, 80% and 100% once each in a month", async () => {
		const x = scripted({ limit: "1" });
		for (let i = 0; i < 110; i += 1) {
			await callX(
				x.ctx,
				{ url: POST_URL, cost: { item: "user_read" } },
				ANY,
			).catch(() => undefined);
		}
		const logged = x.logs
			.filter((l) => l.msg === "x_spend_threshold")
			.map((l) => l.fields?.percent);
		expect(logged).toEqual([50, 80, 100]);
		expect(JSON.stringify(x.logs)).not.toMatch(/token/i);
	});
});

describe("out of credits", () => {
	it.each([
		[402, "{}"],
		[403, '{"detail":"Your account has no credits"}'],
		[429, '{"title":"UsageCapExceeded"}'],
	])("maps %s to the credits text and logs it", async (status, body) => {
		const x = scripted({ answer: () => new Response(body, { status }) });
		const error = await callX(
			x.ctx,
			{ url: POST_URL, cost: { item: "post_create" } },
			ANY,
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(PermanentError);
		expect((error as PermanentError).userMessage).toBe(
			"X posting is paused: this tool's X credits are used up.",
		);
		expect(x.logs.map((l) => l.msg)).toContain("x_credits_exhausted");
		expect(await KV.get(KEY)).toBeNull();
	});

	it("keeps a plain 429 and a plain 403 as before", async () => {
		const rate = scripted({
			answer: () =>
				new Response('{"title":"Too Many Requests"}', {
					status: 429,
					headers: { "retry-after": "7" },
				}),
		});
		await expect(callX(rate.ctx, { url: POST_URL }, ANY)).rejects.toMatchObject(
			{ retryAfterSeconds: 7 },
		);
		const denied = scripted({
			answer: () => new Response('{"title":"Forbidden"}', { status: 403 }),
		});
		await expect(
			callXIgnoringBody(denied.ctx, { url: POST_URL }),
		).rejects.toBeInstanceOf(PermanentError);
	});
});
