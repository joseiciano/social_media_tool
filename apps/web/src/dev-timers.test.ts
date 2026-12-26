import { describe, expect, it, vi } from "vitest";
import { handleDevTimer } from "./dev-timers";

describe("dev timers route handler", () => {
	it("returns 404 without calling the Jobs Worker unless DEV_ROUTES is 1", async () => {
		const jobs = { run: vi.fn() };
		expect((await handleDevTimer(undefined, jobs, "heartbeat")).status).toBe(
			404,
		);
		expect((await handleDevTimer("0", jobs, "heartbeat")).status).toBe(404);
		expect(jobs.run).not.toHaveBeenCalled();
	});

	it("runs the named timer when DEV_ROUTES is 1", async () => {
		const jobs = { run: vi.fn().mockResolvedValue({ ran: true }) };
		const response = await handleDevTimer("1", jobs, "heartbeat");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ timer: "heartbeat", ran: true });
		expect(jobs.run).toHaveBeenCalledWith("heartbeat");
	});

	it("returns 404 for an unknown timer and 400 for a malformed name", async () => {
		const jobs = { run: vi.fn().mockResolvedValue({ ran: false }) };
		expect((await handleDevTimer("1", jobs, "nope")).status).toBe(404);
		expect((await handleDevTimer("1", jobs, "../x")).status).toBe(400);
		expect(jobs.run).toHaveBeenCalledTimes(1);
	});
});
