import type { PostOptionField } from "@app/connections";
import { describe, expect, it } from "vitest";
import {
	blockedSelectReason,
	EMPTY_OPTIONS_CHECK,
	enabledChoices,
	initialValues,
	optionProblems,
	PostOptionFields,
	type PostOptionsCheck,
	visibleFields,
	visibleValues,
} from "./post-options-model";

const check = (partial: Partial<PostOptionsCheck> = {}): PostOptionsCheck => ({
	...EMPTY_OPTIONS_CHECK,
	...partial,
});
const ids = (fields: PostOptionField[]) => fields.map((f) => f.id);

const commercial: PostOptionField = {
	type: "boolean",
	id: "commercial",
	label: "Commercial",
};
const brand: PostOptionField = {
	type: "text",
	id: "brand",
	label: "Brand",
	required: true,
	showWhen: { field: "commercial", equals: true },
};

describe("initialValues", () => {
	it("holds each default, false for a boolean without one, nothing for text, select and notice without one", () => {
		const fields: PostOptionField[] = [
			{ type: "text", id: "t", label: "T", default: "hi" },
			{ type: "text", id: "t2", label: "T2" },
			{ type: "select", id: "s", label: "S", choices: [], default: "a" },
			{ type: "select", id: "s2", label: "S2", choices: [] },
			{ type: "boolean", id: "b", label: "B", default: true },
			{ type: "boolean", id: "b2", label: "B2" },
			{ type: "notice", id: "n", label: "N", text: "x", placement: "section" },
		];
		expect(initialValues(fields)).toEqual({
			t: "hi",
			s: "a",
			b: true,
			b2: false,
		});
	});
});

describe("visibleFields and showWhen", () => {
	it("shows a field whose boolean trigger holds the value", () => {
		expect(
			ids(visibleFields([commercial, brand], { commercial: true })),
		).toEqual(["commercial", "brand"]);
	});

	it("treats a boolean with no value as false", () => {
		expect(ids(visibleFields([commercial, brand], {}))).toEqual(["commercial"]);
	});

	it("shows a field with showWhen equals false while the boolean is off or unset", () => {
		const inverse: PostOptionField = {
			type: "text",
			id: "why",
			label: "Why",
			showWhen: { field: "commercial", equals: false },
		};
		expect(ids(visibleFields([commercial, inverse], {}))).toContain("why");
		expect(
			ids(visibleFields([commercial, inverse], { commercial: false })),
		).toContain("why");
		expect(
			ids(visibleFields([commercial, inverse], { commercial: true })),
		).not.toContain("why");
	});

	it("counts a hidden boolean as false even when it holds true", () => {
		const fields: PostOptionField[] = [
			{ type: "boolean", id: "a", label: "A" },
			{
				type: "boolean",
				id: "b",
				label: "B",
				showWhen: { field: "a", equals: true },
			},
			{
				type: "text",
				id: "c",
				label: "C",
				showWhen: { field: "b", equals: true },
			},
			{
				type: "text",
				id: "d",
				label: "D",
				showWhen: { field: "b", equals: false },
			},
		];
		const values = { a: false, b: true };
		expect(ids(visibleFields(fields, values))).toEqual(["a", "d"]);
		expect(ids(visibleFields(fields, { a: true, b: true }))).toEqual([
			"a",
			"b",
			"c",
		]);
	});

	it("hides a field that depends on a missing field", () => {
		const orphan: PostOptionField = {
			type: "text",
			id: "o",
			label: "O",
			showWhen: { field: "nope", equals: true },
		};
		expect(ids(visibleFields([orphan], {}))).toEqual([]);
	});

	it("shows a select-dependent field only for the matching choice", () => {
		const kind: PostOptionField = {
			type: "select",
			id: "kind",
			label: "Kind",
			choices: [
				{ value: "a", label: "A" },
				{ value: "b", label: "B" },
			],
			default: "a",
		};
		const extra: PostOptionField = {
			type: "text",
			id: "extra",
			label: "Extra",
			showWhen: { field: "kind", equals: "b" },
		};
		expect(
			ids(visibleFields([kind, extra], initialValues([kind, extra]))),
		).toEqual(["kind"]);
		expect(ids(visibleFields([kind, extra], { kind: "b" }))).toEqual([
			"kind",
			"extra",
		]);
	});

	it("does not loop forever on fields that depend on each other", () => {
		const a: PostOptionField = {
			type: "boolean",
			id: "a",
			label: "A",
			showWhen: { field: "b", equals: true },
		};
		const b: PostOptionField = {
			type: "boolean",
			id: "b",
			label: "B",
			showWhen: { field: "a", equals: true },
		};
		expect(ids(visibleFields([a, b], { a: true, b: true }))).toEqual([]);
	});
});

describe("visibleValues", () => {
	const fields: PostOptionField[] = [
		{ type: "text", id: "title", label: "Title" },
		{ type: "select", id: "privacy", label: "Privacy", choices: [] },
		commercial,
		brand,
		{ type: "notice", id: "n", label: "N", text: "x", placement: "section" },
	];

	it("drops the value of a hidden field", () => {
		expect(visibleValues(fields, { brand: "Acme", commercial: false })).toEqual(
			{
				commercial: false,
			},
		);
	});

	it("keeps the value of a shown field and sends a boolean with no value as false", () => {
		expect(visibleValues(fields, { commercial: true, brand: "Acme" })).toEqual({
			commercial: true,
			brand: "Acme",
		});
		expect(visibleValues(fields, {})).toEqual({ commercial: false });
	});

	it("leaves out an empty text or select", () => {
		expect(visibleValues(fields, { title: "", privacy: "" })).toEqual({
			commercial: false,
		});
	});

	it("never sends a notice", () => {
		expect(visibleValues(fields, { n: "x" })).not.toHaveProperty("n");
	});

	it("uses the default of a field the user did not touch", () => {
		const withDefault: PostOptionField[] = [
			{ type: "boolean", id: "comments", label: "C", default: true },
		];
		expect(visibleValues(withDefault, {})).toEqual({ comments: true });
	});
});

describe("enabledChoices and blockedSelectReason", () => {
	const privacy = (
		choices: Extract<PostOptionField, { type: "select" }>["choices"],
		extra: Partial<Extract<PostOptionField, { type: "select" }>> = {},
	): PostOptionField => ({
		type: "select",
		id: "privacy",
		label: "Privacy",
		required: true,
		choices,
		...extra,
	});

	it("drops choices the platform disabled and choices the schema refuses", () => {
		const field = privacy([
			{ value: "a", label: "A", disabled: true },
			{ value: "b", label: "B" },
			{ value: "c", label: "C" },
		]) as Extract<PostOptionField, { type: "select" }>;
		expect(
			enabledChoices(
				field,
				check({ disabledChoices: { privacy: { c: "no" } } }),
			).map((c) => c.value),
		).toEqual(["b"]);
	});

	it("is null when a choice can still be picked", () => {
		const fields = [
			privacy([
				{ value: "a", label: "A", disabled: true, disabledReason: "Off." },
				{ value: "b", label: "B" },
			]),
		];
		expect(blockedSelectReason(fields, {}, check())).toBeNull();
	});

	it("returns the reason of a disabled choice when every choice is disabled", () => {
		const fields = [
			privacy([
				{ value: "a", label: "A", disabled: true, disabledReason: "A is off." },
				{ value: "b", label: "B", disabled: true },
			]),
		];
		expect(blockedSelectReason(fields, {}, check())).toBe("A is off.");
	});

	it("prefers the field's own disabledReason", () => {
		const fields = [
			privacy(
				[
					{
						value: "a",
						label: "A",
						disabled: true,
						disabledReason: "A is off.",
					},
				],
				{ disabledReason: "Posting is paused." },
			),
		];
		expect(blockedSelectReason(fields, {}, check())).toBe("Posting is paused.");
	});

	it("blocks when the schema refuses every choice", () => {
		const fields = [
			privacy([
				{ value: "a", label: "A" },
				{ value: "b", label: "B" },
			]),
		];
		const refused = check({
			disabledChoices: { privacy: { a: "Not a.", b: "Not b." } },
		});
		expect(blockedSelectReason(fields, {}, refused)).toBe(
			"No choice is available for Privacy.",
		);
	});

	it("blocks a required select with no choices at all", () => {
		expect(blockedSelectReason([privacy([])], {}, check())).toBe(
			"No choice is available for Privacy.",
		);
	});

	it("ignores an optional select and a hidden select", () => {
		expect(
			blockedSelectReason([privacy([], { required: false })], {}, check()),
		).toBeNull();
		expect(
			blockedSelectReason(
				[
					commercial,
					privacy([], { showWhen: { field: "commercial", equals: true } }),
				],
				{},
				check(),
			),
		).toBeNull();
	});
});

describe("optionProblems", () => {
	it("flags a shown required text with no value", () => {
		const result = optionProblems(
			[commercial, brand],
			{ commercial: true },
			check(),
		);
		expect(result.errors).toEqual({ brand: "This field is required." });
		expect(result.count).toBe(1);
		expect(result.summary).toBe("Brand: This field is required.");
	});

	it("does not flag a hidden required field", () => {
		expect(optionProblems([commercial, brand], {}, check())).toEqual({
			errors: {},
			count: 0,
			summary: null,
		});
	});

	it("does not demand a required boolean or a disabled required field", () => {
		const fields: PostOptionField[] = [
			{ type: "boolean", id: "b", label: "B", required: true },
			{ type: "text", id: "t", label: "T", required: true, disabled: true },
		];
		expect(optionProblems(fields, {}, check()).count).toBe(0);
	});

	it("reports the platform's error only for a shown field", () => {
		const platform = check({
			errors: { brand: "Too long.", title: "Bad title." },
		});
		const fields: PostOptionField[] = [
			{ type: "text", id: "title", label: "Title" },
			commercial,
			{ ...brand, required: false },
		];
		const hidden = optionProblems(fields, { title: "x" }, platform);
		expect(hidden.errors).toEqual({ title: "Bad title." });
		const shown = optionProblems(
			fields,
			{ title: "x", commercial: true, brand: "y" },
			platform,
		);
		expect(shown.errors).toEqual({ title: "Bad title.", brand: "Too long." });
		expect(shown.count).toBe(2);
	});

	it("prefers the required message over the platform's when the value is missing", () => {
		const result = optionProblems(
			[{ type: "text", id: "title", label: "Title", required: true }],
			{},
			check({ errors: { title: "Enter a title." } }),
		);
		expect(result.errors.title).toBe("This field is required.");
	});

	it("counts general messages and a blocked select, and summarises the blocked select first", () => {
		const select: PostOptionField = {
			type: "select",
			id: "privacy",
			label: "Privacy",
			required: true,
			choices: [
				{ value: "a", label: "A", disabled: true, disabledReason: "Off." },
			],
		};
		const result = optionProblems(
			[select],
			{},
			check({ general: ["Something general."] }),
		);
		expect(result.count).toBe(3);
		expect(result.summary).toBe("Off.");
		const noBlock = optionProblems([], {}, check({ general: ["G1", "G2"] }));
		expect(noBlock.count).toBe(2);
		expect(noBlock.summary).toBe("G1");
	});
});

describe("PostOptionFields", () => {
	const valid: PostOptionField[] = [
		{ type: "text", id: "t", label: "T" },
		{
			type: "select",
			id: "s",
			label: "S",
			choices: [{ value: "a", label: "A" }],
		},
		{ type: "boolean", id: "b", label: "B", default: false },
		{
			type: "notice",
			id: "n",
			label: "N",
			text: "x",
			placement: "beforeSubmit",
		},
	];

	it("accepts one of each kind", () => {
		expect(PostOptionFields.safeParse(valid).success).toBe(true);
	});

	it.each([
		["an unknown type", [{ type: "slider", id: "x", label: "X" }]],
		["a select without choices", [{ type: "select", id: "x", label: "X" }]],
		[
			"a notice without placement",
			[{ type: "notice", id: "x", label: "X", text: "t" }],
		],
		[
			"a notice with a bad placement",
			[{ type: "notice", id: "x", label: "X", text: "t", placement: "top" }],
		],
		["an empty id", [{ type: "text", id: "", label: "X" }]],
		[
			"a boolean default that is a string",
			[{ type: "boolean", id: "x", label: "X", default: "yes" }],
		],
		[
			"a showWhen without a field",
			[{ type: "text", id: "x", label: "X", showWhen: { equals: true } }],
		],
		[
			"more than 10 choices",
			[
				{
					type: "select",
					id: "x",
					label: "X",
					choices: Array.from({ length: 11 }, (_, i) => ({
						value: String(i),
						label: "c",
					})),
				},
			],
		],
		[
			"more than 40 fields",
			Array.from({ length: 41 }, (_, i) => ({
				type: "text",
				id: `f${i}`,
				label: "F",
			})),
		],
		[
			"more than 5 links",
			[
				{
					type: "notice",
					id: "x",
					label: "X",
					text: "t",
					placement: "section",
					links: Array.from({ length: 6 }, () => ({ text: "a", href: "b" })),
				},
			],
		],
	])("rejects %s", (_name, input) => {
		expect(PostOptionFields.safeParse(input).success).toBe(false);
	});

	it("accepts exactly 40 fields and 10 choices", () => {
		const forty = Array.from({ length: 40 }, (_, i) => ({
			type: "text",
			id: `f${i}`,
			label: "F",
		}));
		expect(PostOptionFields.safeParse(forty).success).toBe(true);
		const ten = [
			{
				type: "select",
				id: "x",
				label: "X",
				choices: Array.from({ length: 10 }, (_, i) => ({
					value: String(i),
					label: "c",
				})),
			},
		];
		expect(PostOptionFields.safeParse(ten).success).toBe(true);
	});
});
