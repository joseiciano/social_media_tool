import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clearStubMail,
	createStubTransport,
	selectMailTransport,
	sentStubMail,
} from "./index";

const message = {
	to: "ada@example.test",
	subject: "Reset your password",
	body: "Open https://app.example.test/api/auth/reset-password/abc to continue.",
};

afterEach(() => {
	clearStubMail();
	vi.restoreAllMocks();
});

describe("stub transport", () => {
	it("records the email in memory", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		await createStubTransport().send(message);
		expect(sentStubMail()).toEqual([message]);
	});

	it("prints the recipient, subject and body with the link to the terminal", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		await createStubTransport().send(message);
		expect(log).toHaveBeenCalledTimes(1);
		const printed = String(log.mock.calls[0]?.[0]);
		expect(printed).toContain(message.to);
		expect(printed).toContain(message.subject);
		expect(printed).toContain(
			"https://app.example.test/api/auth/reset-password/abc",
		);
	});

	it("keeps only the newest 50 emails", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const transport = createStubTransport();
		for (let n = 0; n < 60; n++) {
			await transport.send({ ...message, subject: `mail ${n}` });
		}
		const sent = sentStubMail();
		expect(sent).toHaveLength(50);
		expect(sent[0]?.subject).toBe("mail 10");
	});
});

describe("selectMailTransport", () => {
	it("returns the stub only when DEV_ROUTES is 1", () => {
		expect(selectMailTransport({ DEV_ROUTES: "1" })).toBeDefined();
	});

	it.each([undefined, "", "0", "true", "yes"])(
		"returns no transport when DEV_ROUTES is %j",
		(value) => {
			expect(selectMailTransport({ DEV_ROUTES: value })).toBeUndefined();
		},
	);

	it("a deployed Worker with no transport never prints or records anything", () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		selectMailTransport({ DEV_ROUTES: undefined });
		expect(log).not.toHaveBeenCalled();
		expect(sentStubMail()).toEqual([]);
	});
});
