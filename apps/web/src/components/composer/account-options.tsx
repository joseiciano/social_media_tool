import type { PostOptionField } from "@app/connections";
import { providerDisplayName } from "@app/connections/result-codes";
import {
	type OptionValue,
	type OptionValues,
	type PostOptionsCheck,
	type PostOptionsLoad,
	visibleFields,
} from "@app/scheduler/post-options-model";
import type { ComposerAccount } from "../../server/posts";
import { PlatformBadge } from "../channels/platform-badge";
import { OptionField, OptionNotice } from "./option-field";

export type OptionsLoadView =
	| { status: "loading" }
	| { status: "failed" }
	| { status: "loaded"; load: PostOptionsLoad };

/** The fields of an account's loaded options, or none. */
export function fieldsOf(view: OptionsLoadView): PostOptionField[] {
	return view.status === "loaded" && view.load.state === "ok"
		? view.load.fields
		: [];
}

/**
 * The options section of one chosen account: headed with the platform badge and handle, then each shown
 * field, or the reason the options could not load.
 */
export function AccountOptions(props: {
	account: ComposerAccount;
	view: OptionsLoadView;
	values: OptionValues;
	errors: Record<string, string>;
	check: PostOptionsCheck;
	general: string[];
	onChange: (fieldId: string, value: OptionValue) => void;
	onRetry: () => void;
}) {
	const { account, view } = props;
	const headingId = `options-${account.id}`;
	const name = providerDisplayName(account.platform);
	const message =
		view.status === "failed"
			? {
					text: `Could not load the options for ${account.handle}.`,
					retry: true,
				}
			: view.status === "loaded" && view.load.state !== "ok"
				? {
						text: view.load.message,
						retry: view.load.state === "retry",
					}
				: null;
	const fields = fieldsOf(view);
	const shown = visibleFields(fields, props.values);
	return (
		<section
			aria-labelledby={headingId}
			className="mt-4 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
		>
			<h3
				id={headingId}
				className="flex items-center gap-2 text-sm font-medium"
			>
				<PlatformBadge platform={account.platform} size="sm" />
				<span>{name}</span>
				<span className="min-w-0 truncate text-xs font-normal text-slate-600 dark:text-slate-400">
					{account.handle}
				</span>
			</h3>
			{view.status === "loading" ? (
				<p
					role="status"
					className="mt-2 text-xs text-slate-600 dark:text-slate-400"
				>
					Loading the options for {account.handle}.
				</p>
			) : null}
			{message ? (
				<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
					<p role="alert" className="text-sm text-red-800 dark:text-red-300">
						{message.text}
					</p>
					{message.retry ? (
						<button
							type="button"
							onClick={props.onRetry}
							className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
						>
							Try again
						</button>
					) : null}
				</div>
			) : null}
			{shown.length > 0 ? (
				<div className="mt-3 space-y-3" aria-live="polite">
					{shown
						.filter(
							(field) =>
								field.type !== "notice" || field.placement === "section",
						)
						.map((field) => (
							<OptionField
								key={field.id}
								prefix={account.id}
								field={field}
								value={props.values[field.id]}
								error={props.errors[field.id]}
								check={props.check}
								onChange={(value) => props.onChange(field.id, value)}
							/>
						))}
				</div>
			) : null}
			{props.general.map((text) => (
				<p
					key={text}
					role="alert"
					className="mt-2 text-xs text-red-800 dark:text-red-300"
				>
					{text}
				</p>
			))}
		</section>
	);
}

/** The `beforeSubmit` notices of every chosen account, each group headed with its account, above Schedule. */
export function BeforeSubmitNotices(props: {
	groups: { account: ComposerAccount; fields: PostOptionField[] }[];
}) {
	const groups = props.groups
		.map((group) => ({
			account: group.account,
			notices: group.fields.flatMap((field) =>
				field.type === "notice" && field.placement === "beforeSubmit"
					? [field]
					: [],
			),
		}))
		.filter((group) => group.notices.length > 0);
	if (groups.length === 0) return null;
	return (
		<div aria-live="polite" className="mt-4 space-y-3">
			{groups.map((group) => (
				<section
					key={group.account.id}
					aria-label={`${group.account.handle} notices`}
				>
					<h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
						{providerDisplayName(group.account.platform)} (
						{group.account.handle})
					</h3>
					<div className="mt-1 space-y-1">
						{group.notices.map((notice) => (
							<OptionNotice key={notice.id} field={notice} />
						))}
					</div>
				</section>
			))}
		</div>
	);
}
