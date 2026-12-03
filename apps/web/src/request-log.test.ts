import { afterEach, describe, expect, it, vi } from "vitest";
import { withRequestLog } from "./request-log";

afterEach(() => vi.restoreAllMocks());

describe("withRequestLog", () => {
	it("writes exactly one JSON line with the request id, also in the header", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
		const response = await withRequestLog(
			new Request("https://app.test/some/path?x=1", { method: "POST" }),
			async () => new Response("ok", { status: 201 }),
		);
		expect(log).toHaveBeenCalledTimes(1);
		const line = JSON.parse(String(log.mock.calls[0]?.[0]));
		expect(line).toMatchObject({
			msg: "request",
			method: "POST",
			path: "/some/path",
			status: 201,
		});
		expect(line.requestId).toMatch(/^[0-9a-f-]{36}$/);
		expect(response.headers.get("x-request-id")).toBe(line.requestId);
		expect(await response.text()).toBe("ok");
	});

	it("logs one line with status 500 when the handler throws", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
		await expect(
			withRequestLog(new Request("https://app.test/"), async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		expect(log).toHaveBeenCalledTimes(1);
		expect(JSON.parse(String(log.mock.calls[0]?.[0])).status).toBe(500);
	});
});
