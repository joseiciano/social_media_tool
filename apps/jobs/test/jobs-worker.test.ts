import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("Jobs Worker", () => {
	it("serves no public routes", async () => {
		const response = await exports.default.fetch("https://jobs.test/anything");
		expect(response.status).toBe(404);
	}, 30_000);

	it("runs in workerd with the R2 binding available", async () => {
		const { env } = await import("cloudflare:workers");
		await env.MEDIA.put("probe", "ok");
		expect(await (await env.MEDIA.get("probe"))?.text()).toBe("ok");
	});
});
