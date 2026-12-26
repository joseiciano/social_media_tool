import type { PostOptionField } from "@app/connections";
import type {
	OptionValue,
	PostOptionsCheck,
} from "@app/scheduler/post-options-model";
import { enabledChoices } from "@app/scheduler/post-options-model";

const CONTROL =
	"mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-red-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:aria-[invalid=true]:border-red-400";
const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";
const HINT = "mt-1 text-xs text-slate-600 dark:text-slate-400";
const LONG_TEXT = 80;

function domId(prefix: string, id: string, part: string): string {
	return `${prefix}-${id.replace(/[^A-Za-z0-9_-]/g, "_")}-${part}`;
}

function safeHref(href: string): string | null {
	try {
		const url = new URL(href);
		return url.protocol === "https:" ? url.href : null;
	} catch {
		return null;
	}
}

/** A notice: its text and its links. Links open in a new tab and only `https` addresses become links. */
export function OptionNotice(props: {
	field: Extract<PostOptionField, { type: "notice" }>;
}) {
	const { field } = props;
	return (
		<p className="text-xs text-slate-700 dark:text-slate-300">
			{field.text}
			{field.links?.map((link) => {
				const href = safeHref(link.href);
				return (
					<span key={`${link.text}-${link.href}`}>
						{" "}
						{href ? (
							<a
								href={href}
								target="_blank"
								rel="noopener noreferrer"
								className={`font-medium text-indigo-800 underline dark:text-indigo-300 ${FOCUS}`}
							>
								{link.text}
								<span className="sr-only"> (opens in a new tab)</span>
							</a>
						) : (
							link.text
						)}
					</span>
				);
			})}
		</p>
	);
}

/**
 * One option field of a platform: a text input (a textarea for a long default), a select, a switch or a
 * notice. Help, the disabled reason and the error are tied to the control with `aria-describedby`.
 */
export function OptionField(props: {
	prefix: string;
	field: PostOptionField;
	value: OptionValue | undefined;
	error: string | undefined;
	check: PostOptionsCheck;
	onChange: (value: OptionValue) => void;
}) {
	const { field, prefix } = props;
	if (field.type === "notice") return <OptionNotice field={field} />;
	const controlId = domId(prefix, field.id, "input");
	const helpId = domId(prefix, field.id, "help");
	const reasonId = domId(prefix, field.id, "reason");
	const errorId = domId(prefix, field.id, "error");
	const showReason = field.disabled === true && Boolean(field.disabledReason);
	const describedBy =
		[
			field.help ? helpId : null,
			showReason ? reasonId : null,
			props.error ? errorId : null,
		]
			.filter(Boolean)
			.join(" ") || undefined;
	const required = field.required === true && field.disabled !== true;
	const label = (
		<>
			{field.label}
			{required ? (
				<span className="ml-1 text-xs font-normal text-slate-600 dark:text-slate-400">
					(required)
				</span>
			) : null}
		</>
	);
	const notes = (
		<>
			{field.help ? (
				<p id={helpId} className={HINT}>
					{field.help}
				</p>
			) : null}
			{showReason ? (
				<p id={reasonId} className={HINT}>
					{field.disabledReason}
				</p>
			) : null}
			{props.error ? (
				<p
					id={errorId}
					role="alert"
					className="mt-1 text-xs text-red-800 dark:text-red-300"
				>
					{props.error}
				</p>
			) : null}
		</>
	);

	if (field.type === "boolean") {
		const on = props.value === true;
		return (
			<div>
				<label className="flex items-center gap-3 text-sm font-medium">
					<span className="relative inline-flex h-5 w-9 shrink-0">
						<input
							id={controlId}
							type="checkbox"
							role="switch"
							aria-checked={on}
							checked={on}
							disabled={field.disabled === true}
							aria-describedby={describedBy}
							onChange={(event) => props.onChange(event.currentTarget.checked)}
							className="peer sr-only"
						/>
						<span
							aria-hidden="true"
							className="absolute inset-0 rounded-full border border-slate-500 bg-slate-200 peer-checked:border-indigo-700 peer-checked:bg-indigo-700 peer-disabled:opacity-50 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600 dark:bg-slate-700 dark:peer-checked:border-indigo-400 dark:peer-checked:bg-indigo-500"
						/>
						<span
							aria-hidden="true"
							className="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-slate-700 transition-transform peer-checked:translate-x-4 peer-checked:bg-white dark:bg-slate-300"
						/>
					</span>
					<span>{label}</span>
					<span className="text-xs font-normal text-slate-600 dark:text-slate-400">
						{on ? "On" : "Off"}
					</span>
				</label>
				<div className="ml-12">{notes}</div>
			</div>
		);
	}

	if (field.type === "select") {
		const current = typeof props.value === "string" ? props.value : "";
		const refused = props.check.disabledChoices[field.id] ?? {};
		const choiceLabel = (choice: (typeof field.choices)[number]) => {
			const reason =
				refused[choice.value] ??
				(choice.disabled ? choice.disabledReason : undefined);
			return reason ? `${choice.label} (${reason})` : choice.label;
		};
		const none = enabledChoices(field, props.check).length === 0;
		return (
			<div>
				<label htmlFor={controlId} className="block text-sm font-medium">
					{label}
				</label>
				<select
					id={controlId}
					value={current}
					disabled={field.disabled === true || none}
					aria-required={required || undefined}
					aria-invalid={props.error ? true : undefined}
					aria-describedby={describedBy}
					onChange={(event) => props.onChange(event.currentTarget.value)}
					className={`${CONTROL} ${FOCUS}`}
				>
					{required ? (
						<option value="" disabled>
							Select
						</option>
					) : (
						<option value="">None</option>
					)}
					{field.choices.map((choice) => (
						<option
							key={choice.value}
							value={choice.value}
							disabled={
								choice.disabled === true ||
								(refused[choice.value] !== undefined &&
									choice.value !== current)
							}
						>
							{choiceLabel(choice)}
						</option>
					))}
				</select>
				{notes}
			</div>
		);
	}

	const text = typeof props.value === "string" ? props.value : "";
	const long =
		(field.default ?? "").length > LONG_TEXT ||
		(field.default ?? "").includes("\n");
	const shared = {
		id: controlId,
		value: text,
		disabled: field.disabled === true,
		"aria-required": required || undefined,
		"aria-invalid": props.error ? (true as const) : undefined,
		"aria-describedby": describedBy,
		className: `${CONTROL} ${FOCUS}`,
	};
	return (
		<div>
			<label htmlFor={controlId} className="block text-sm font-medium">
				{label}
			</label>
			{long ? (
				<textarea
					{...shared}
					rows={4}
					onChange={(event) => props.onChange(event.currentTarget.value)}
				/>
			) : (
				<input
					{...shared}
					type="text"
					onChange={(event) => props.onChange(event.currentTarget.value)}
				/>
			)}
			{notes}
		</div>
	);
}
