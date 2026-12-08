import { clearStubMail, createStubTransport } from "@app/mail";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleDevMail } from "./dev-mail";

afterEach(() => {
	clearStubMail();
	vi.restoreAllMocks();
});

describe("dev mail route handler", () => {
	it("returns 404 when DEV_ROUTES is not 1, even with mail recorded", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		await createStubTransport().send({
			to: "a@b.test",
			subject: "s",
			body: "b",
		});
		expect((await handleDevMail(undefined, null)).status).toBe(404);
		expect((await handleDevMail("0", null)).status).toBe(404);
	});

	it("lists the recorded mail, and filters by recipient", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const stub = createStubTransport();
		await stub.send({ to: "a@b.test", subject: "one", body: "x" });
		await stub.send({ to: "c@d.test", subject: "two", body: "y" });
		const all = await (await handleDevMail("1", null)).json();
		expect(all).toHaveLength(2);
		const some = await (await handleDevMail("1", "c@d.test")).json();
		expect(some).toEqual([{ to: "c@d.test", subject: "two", body: "y" }]);
	});
});
