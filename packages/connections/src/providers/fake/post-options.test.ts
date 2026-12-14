import { afterEach, describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { fakeAdapter } from "./adapter";
import { setFakeFaults } from "./faults";
import { FakePostOptions } from "./post-options";
import { devEnv, fakeChannel, fakeCred, fakeCtx } from "./test-support";

const describeOptions = () =>
	fakeAdapter.describePostOptions(fakeCtx(), fakeChannel, fakeCred());

afterEach(() =>
	setFakeFaults(devEnv, { postOptions: "default", describe: "ok" }),
);

describe("fake describePostOptions", () => {
	it("returns the kitchen-sink set after the switch is set, and the default set after it is cleared", async () => {
		const initial = await describeOptions();
		expect(initial.map((f) => f.id)).toEqual(["visibility"]);

		await setFakeFaults(devEnv, { postOptions: "kitchen-sink" });
		const sink = await describeOptions();
		expect(sink.map((f) => f.id)).toContain("title");
		expect(sink.map((f) => f.id)).not.toContain("visibility");

		await setFakeFaults(devEnv, { postOptions: "default" });
		expect((await describeOptions()).map((f) => f.id)).toEqual(["visibility"]);
	});

	it("the kitchen-sink set has one of each kind and each feature the composer must render", async () => {
		await setFakeFaults(devEnv, { postOptions: "kitchen-sink" });
		const fields = await describeOptions();
		expect(new Set(fields.map((f) => f.type))).toEqual(
			new Set(["text", "select", "boolean", "notice"]),
		);
		const byId = (id: string) => fields.find((f) => f.id === id);

		expect(byId("title")).toMatchObject({ type: "text", required: true });
		expect(byId("privacy")).toMatchObject({ type: "select", required: true });
		expect(byId("duet")).toMatchObject({
			type: "boolean",
			disabled: true,
			disabledReason: "Duets are off for this account.",
		});
		const privacy = byId("privacy");
		if (privacy?.type !== "select") throw new Error("privacy is a select");
		expect(privacy.choices.find((c) => c.disabled)).toMatchObject({
			value: "friends",
			disabledReason: "Friends posts are not available yet.",
		});
		expect(byId("brand")?.showWhen).toEqual({
			field: "commercial",
			equals: true,
		});
		expect(
			fields
				.filter((f) => f.type === "notice")
				.map((f) => (f.type === "notice" ? f.placement : null))
				.sort(),
		).toEqual(expect.arrayContaining(["beforeSubmit", "section"]));
	});

	it.each([
		["permanent", PermanentError],
		["reconnect", ReconnectNeededError],
		["retryable", RetryableError],
	] as const)(
		"a %s describe fault throws its typed error once, then clears",
		async (result, errorClass) => {
			await setFakeFaults(devEnv, { describe: result });
			await expect(describeOptions()).rejects.toBeInstanceOf(errorClass);
			await expect(describeOptions()).resolves.toHaveLength(1);
		},
	);

	it("a describe fault does not change which set is returned afterwards", async () => {
		await setFakeFaults(devEnv, {
			postOptions: "kitchen-sink",
			describe: "retryable",
		});
		await expect(describeOptions()).rejects.toBeInstanceOf(RetryableError);
		expect((await describeOptions()).map((f) => f.id)).toContain("title");
	});
});

describe("FakePostOptions", () => {
	const issues = (input: unknown) => {
		const result = FakePostOptions.safeParse(input);
		if (result.success) return {};
		const out: Record<string, string> = {};
		for (const issue of result.error.issues) {
			out[String(issue.path[0])] ??= issue.message;
		}
		return out;
	};

	it("accepts the default set's value", () => {
		expect(FakePostOptions.safeParse({ visibility: "public" }).success).toBe(
			true,
		);
	});

	it("rejects a visibility outside the default set", () => {
		expect(issues({ visibility: "secret" })).toHaveProperty("visibility");
	});

	it("asks for the title and privacy once any kitchen-sink value is present", () => {
		expect(issues({ allowComments: true })).toEqual({
			title: "Enter a title.",
			privacy: "Choose who can see this.",
		});
	});

	it("rejects a blank title", () => {
		expect(issues({ title: "   ", privacy: "public" })).toEqual({
			title: "Enter a title.",
		});
	});

	it("accepts a complete kitchen-sink value", () => {
		expect(
			issues({ title: "Hi", privacy: "public", allowComments: true }),
		).toEqual({});
	});

	it("errors on `brand` when commercial is on without a brand", () => {
		expect(
			issues({ title: "Hi", privacy: "public", commercial: true }),
		).toEqual({ brand: "Enter the brand name." });
		expect(
			issues({
				title: "Hi",
				privacy: "public",
				commercial: true,
				brand: "Acme",
			}),
		).toEqual({});
	});

	it("errors on `privacy` when commercial is on and privacy is only-me", () => {
		expect(
			issues({
				title: "Hi",
				privacy: "only-me",
				commercial: true,
				brand: "Acme",
			}),
		).toEqual({ privacy: "Branded content cannot be private." });
		expect(
			issues({ title: "Hi", privacy: "only-me", commercial: false }),
		).toEqual({});
	});

	it("refuses the friends choice the set lists as disabled", () => {
		expect(issues({ title: "Hi", privacy: "friends" })).toEqual({
			privacy: "Friends posts are not available yet.",
		});
	});
});
