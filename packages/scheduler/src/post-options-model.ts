import type { PostOptionField } from "@app/connections";
import { z } from "zod";

/** The values of one account's option fields, keyed by field id. */
export type OptionValue = string | boolean;
export type OptionValues = Record<string, OptionValue>;

const MAX_FIELDS = 40;
const MAX_CHOICES = 10;
const Text = z.string().max(2000);
const Id = z.string().min(1).max(100);
const Base = {
	id: Id,
	label: Text,
	help: Text.optional(),
	required: z.boolean().optional(),
	disabled: z.boolean().optional(),
	disabledReason: Text.optional(),
	showWhen: z
		.object({ field: Id, equals: z.union([z.string().max(500), z.boolean()]) })
		.optional(),
};

/** The field list as the composer holds it, for the server to check before it trusts it. */
export const PostOptionFieldSchema = z.discriminatedUnion("type", [
	z.object({ ...Base, type: z.literal("text"), default: Text.optional() }),
	z.object({
		...Base,
		type: z.literal("select"),
		default: z.string().max(500).optional(),
		choices: z
			.array(
				z.object({
					value: z.string().max(500),
					label: Text,
					disabled: z.boolean().optional(),
					disabledReason: Text.optional(),
				}),
			)
			.max(MAX_CHOICES),
	}),
	z.object({
		...Base,
		type: z.literal("boolean"),
		default: z.boolean().optional(),
	}),
	z.object({
		...Base,
		type: z.literal("notice"),
		text: Text,
		links: z
			.array(z.object({ text: Text, href: z.string().max(2000) }))
			.max(5)
			.optional(),
		placement: z.enum(["section", "beforeSubmit"]),
	}),
]);
export const PostOptionFields = z.array(PostOptionFieldSchema).max(MAX_FIELDS);

/** What `getPostOptions` returns for one account. */
export type PostOptionsLoad =
	| { state: "ok"; fields: PostOptionField[] }
	| { state: "blocked"; message: string }
	| { state: "reconnect"; message: string }
	| { state: "retry"; message: string };

/** What `checkPostOptions` returns: one message per field id, the messages without a field, and the choices the schema refuses. */
export type PostOptionsCheck = {
	errors: Record<string, string>;
	general: string[];
	disabledChoices: Record<string, Record<string, string>>;
};

export const EMPTY_OPTIONS_CHECK: PostOptionsCheck = {
	errors: {},
	general: [],
	disabledChoices: {},
};

function defaultOf(field: PostOptionField): OptionValue | undefined {
	switch (field.type) {
		case "text":
		case "select":
			return field.default;
		case "boolean":
			return field.default ?? false;
		case "notice":
			return undefined;
	}
}

/** The starting values: each field's default. A field with no default has no value. */
export function initialValues(fields: PostOptionField[]): OptionValues {
	const values: OptionValues = {};
	for (const field of fields) {
		const value = defaultOf(field);
		if (value !== undefined) values[field.id] = value;
	}
	return values;
}

/**
 * The value each shown field holds. A field with `showWhen` shows only when the other field, itself shown,
 * holds that value; a hidden or missing boolean counts as `false`. A text or select with no value is absent.
 */
function resolve(
	fields: PostOptionField[],
	values: OptionValues,
): Map<string, OptionValue | undefined> {
	const byId = new Map(fields.map((field) => [field.id, field]));
	const shown = new Map<string, OptionValue | undefined>();
	const state = new Map<string, "busy" | "done">();
	const visit = (field: PostOptionField): boolean => {
		const known = state.get(field.id);
		if (known === "done") return shown.has(field.id);
		if (known === "busy") return false;
		state.set(field.id, "busy");
		let visible = true;
		if (field.showWhen) {
			const other = byId.get(field.showWhen.field);
			const otherShown = other ? visit(other) : false;
			const raw = other && otherShown ? shown.get(other.id) : undefined;
			const effective =
				raw === undefined && typeof field.showWhen.equals === "boolean"
					? false
					: raw;
			visible = effective === field.showWhen.equals;
		}
		if (visible) shown.set(field.id, values[field.id] ?? defaultOf(field));
		state.set(field.id, "done");
		return visible;
	};
	for (const field of fields) visit(field);
	return shown;
}

/** The fields that show for these values, in order. */
export function visibleFields(
	fields: PostOptionField[],
	values: OptionValues,
): PostOptionField[] {
	const shown = resolve(fields, values);
	return fields.filter((field) => shown.has(field.id));
}

/**
 * The options to send: the value of every shown text, select and boolean field. A hidden field's value is
 * dropped, an empty text or select is left out and a boolean with no value is `false`. The composer and the
 * server both call this before `postOptionsSchema` runs.
 */
export function visibleValues(
	fields: PostOptionField[],
	values: OptionValues,
): OptionValues {
	const shown = resolve(fields, values);
	const result: OptionValues = {};
	for (const field of fields) {
		if (field.type === "notice" || !shown.has(field.id)) continue;
		const value = shown.get(field.id);
		if (field.type === "boolean") result[field.id] = value === true;
		else if (typeof value === "string" && value !== "")
			result[field.id] = value;
	}
	return result;
}

/** The choices of a select that the user can pick: not turned off by the platform and not refused by the schema. */
export function enabledChoices(
	field: Extract<PostOptionField, { type: "select" }>,
	check: PostOptionsCheck,
): Extract<PostOptionField, { type: "select" }>["choices"] {
	return field.choices.filter(
		(choice) =>
			choice.disabled !== true &&
			check.disabledChoices[field.id]?.[choice.value] === undefined,
	);
}

/** Why a required select cannot be filled, or null when it can. */
export function blockedSelectReason(
	fields: PostOptionField[],
	values: OptionValues,
	check: PostOptionsCheck,
): string | null {
	for (const field of visibleFields(fields, values)) {
		if (field.type !== "select" || field.required !== true) continue;
		if (field.choices.length > 0 && enabledChoices(field, check).length > 0) {
			continue;
		}
		return (
			field.disabledReason ??
			field.choices.find((choice) => choice.disabledReason)?.disabledReason ??
			`No choice is available for ${field.label}.`
		);
	}
	return null;
}

export type OptionProblems = {
	/** A message for each field that is wrong, by field id. */
	errors: Record<string, string>;
	/** How many problems stop Schedule for this account. */
	count: number;
	/** The first problem as a sentence for the line near Schedule. */
	summary: string | null;
};

/**
 * Every problem of one account's options: the platform's errors for shown fields, required fields with no
 * value, messages without a field and a required select with no choice to pick.
 */
export function optionProblems(
	fields: PostOptionField[],
	values: OptionValues,
	check: PostOptionsCheck,
): OptionProblems {
	const errors: Record<string, string> = {};
	const shown = visibleFields(fields, values);
	const resolved = visibleValues(fields, values);
	for (const field of shown) {
		if (field.type === "notice") continue;
		const missing =
			field.required === true &&
			field.disabled !== true &&
			field.type !== "boolean" &&
			resolved[field.id] === undefined;
		if (missing) errors[field.id] = "This field is required.";
		else if (check.errors[field.id])
			errors[field.id] = check.errors[field.id] ?? "";
	}
	const blocked = blockedSelectReason(fields, values, check);
	const count =
		Object.keys(errors).length + check.general.length + (blocked ? 1 : 0);
	const first = shown.find((field) => errors[field.id] !== undefined);
	const summary =
		blocked ??
		check.general[0] ??
		(first ? `${first.label}: ${errors[first.id]}` : null);
	return { errors, count, summary };
}
