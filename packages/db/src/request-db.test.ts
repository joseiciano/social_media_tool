import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDb } from "./get-db";
import { withRequestDb } from "./request-db";

const config = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};

function setup() {
	const pending: Promise<unknown>[] = [];
	return {
		waitUntil: (p: Promise<unknown>) => void pending.push(p),
		settled: () => Promise.all(pending),
	};
}

describe("withRequestDb", () => {
	it("ends the pool only after a streamed body is fully read", async () => {
		const ctx = setup();
		let pool: ReturnType<typeof getDb> | undefined;
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const response = await withRequestDb(config, ctx.waitUntil, async () => {
			pool = getDb();
			await pool.query("SELECT 1");
			const encoder = new TextEncoder();
			const body = new ReadableStream<Uint8Array>({
				async start(controller) {
					controller.enqueue(encoder.encode("first;"));
					await gate;
					controller.enqueue(encoder.encode("second"));
					controller.close();
				},
			});
			return new Response(body, { status: 201 });
		});
		expect(response.status).toBe(201);
		expect(pool?.ended).toBe(false);
		const reader = response.body?.getReader();
		const first = await reader?.read();
		expect(new TextDecoder().decode(first?.value)).toBe("first;");
		expect(pool?.ended).toBe(false);
		release?.();
		let text = "";
		for (;;) {
			const chunk = await reader?.read();
			if (!chunk || chunk.done) break;
			text += new TextDecoder().decode(chunk.value);
		}
		expect(text).toBe("second");
		await ctx.settled();
		expect(pool?.ended).toBe(true);
	});

	it("ends the pool when the client cancels the body", async () => {
		const ctx = setup();
		let pool: ReturnType<typeof getDb> | undefined;
		const response = await withRequestDb(config, ctx.waitUntil, async () => {
			pool = getDb();
			await pool.query("SELECT 1");
			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("partial"));
					},
				}),
			);
		});
		expect(pool?.ended).toBe(false);
		await response.body?.cancel();
		await ctx.settled();
		expect(pool?.ended).toBe(true);
	});

	it("ends the pool at once for a response with no body", async () => {
		const ctx = setup();
		let pool: ReturnType<typeof getDb> | undefined;
		const response = await withRequestDb(config, ctx.waitUntil, async () => {
			pool = getDb();
			await pool.query("SELECT 1");
			return new Response(null, { status: 204 });
		});
		expect(response.status).toBe(204);
		expect(pool?.ended).toBe(true);
	});

	it("ends the pool when the handler throws", async () => {
		const ctx = setup();
		let pool: ReturnType<typeof getDb> | undefined;
		await expect(
			withRequestDb(config, ctx.waitUntil, async () => {
				pool = getDb();
				await pool.query("SELECT 1");
				throw new Error("handler failed");
			}),
		).rejects.toThrow("handler failed");
		expect(pool?.ended).toBe(true);
	});
});
