import { type KeyboardEvent, type RefObject, useEffect } from "react";
import { Notice } from "./notice";

export type SummaryState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "ready"; lines: string[] };

type DeleteAccountViewProps = {
	email: string;
	open: boolean;
	summary: SummaryState;
	typedEmail: string;
	password: string;
	canSubmit: boolean;
	pending: boolean;
	passwordError: string | null;
	formError: string | null;
	triggerRef: RefObject<HTMLButtonElement | null>;
	dialogRef: RefObject<HTMLDialogElement | null>;
	onOpen: () => void;
	onCancel: () => void;
	onRetrySummary: () => void;
	onTypedEmailChange: (value: string) => void;
	onPasswordChange: (value: string) => void;
	onSubmit: () => void;
};

const FOCUSABLE = "button:not([disabled]), input:not([disabled])";

const inputClass =
	"mt-1 w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 dark:bg-slate-950 dark:text-slate-100";

const secondaryButton =
	"inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800";

/** Keeps Tab and Shift+Tab inside the dialog. */
function trapTab(event: KeyboardEvent<HTMLDialogElement>) {
	if (event.key !== "Tab") return;
	const items = Array.from(
		event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE),
	);
	const first = items[0];
	const last = items[items.length - 1];
	if (!first || !last) return;
	const active = document.activeElement;
	if (event.shiftKey && active === first) {
		event.preventDefault();
		last.focus();
	} else if (!event.shiftKey && active === last) {
		event.preventDefault();
		first.focus();
	}
}

export function DeleteAccountView(props: DeleteAccountViewProps) {
	const { dialogRef, open } = props;

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		if (open && !dialog.open) dialog.showModal();
		if (!open && dialog.open) dialog.close();
	}, [dialogRef, open]);

	return (
		<>
			<p className="text-sm text-slate-700 dark:text-slate-300">
				This deletes your workspace and everything in it. You cannot undo this.
			</p>
			<button
				ref={props.triggerRef}
				type="button"
				onClick={props.onOpen}
				className="mt-4 inline-flex items-center justify-center rounded-lg border border-red-600 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:border-red-400 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950"
			>
				Delete account…
			</button>
			<dialog
				ref={dialogRef}
				aria-labelledby="delete-title"
				aria-describedby="delete-lead"
				onCancel={(event) => {
					event.preventDefault();
					if (!props.pending) props.onCancel();
				}}
				onKeyDown={trapTab}
				className="m-auto max-h-[92vh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
			>
				<form
					noValidate
					className="p-5"
					onSubmit={(event) => {
						event.preventDefault();
						if (props.canSubmit && !props.pending) props.onSubmit();
					}}
				>
					<h2
						id="delete-title"
						className="text-lg font-semibold text-red-700 dark:text-red-300"
					>
						Delete account
					</h2>
					<div className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
						<p id="delete-lead" className="font-medium">
							This cannot be undone. When you delete your account:
						</p>
						<ul className="mt-1 list-disc space-y-0.5 pl-5">
							{props.summary.status === "ready"
								? props.summary.lines.map((line) => <li key={line}>{line}</li>)
								: null}
							<li>Your sign-in email and password are deleted.</li>
							<li>
								Posts that are already published stay on the platforms. Delete
								them there if you want them gone.
							</li>
						</ul>
					</div>
					{props.summary.status === "loading" ? (
						<p role="status" className="mt-3 text-sm">
							Loading what will be deleted…
						</p>
					) : null}
					{props.summary.status === "error" ? (
						<>
							<Notice kind="error">{props.summary.message}</Notice>
							<button
								type="button"
								onClick={props.onRetrySummary}
								className={`mt-2 ${secondaryButton}`}
							>
								Try again
							</button>
						</>
					) : null}
					<label
						htmlFor="delete-email"
						className="mt-4 block text-sm font-medium"
					>
						Type <span className="font-mono break-all">{props.email}</span> to
						confirm
					</label>
					<input
						id="delete-email"
						name="delete-email"
						autoComplete="off"
						spellCheck={false}
						autoCapitalize="none"
						value={props.typedEmail}
						onChange={(event) => props.onTypedEmailChange(event.target.value)}
						className={`${inputClass} border-slate-300 dark:border-slate-700`}
					/>
					<label
						htmlFor="delete-password"
						className="mt-3 block text-sm font-medium"
					>
						Password
					</label>
					<input
						id="delete-password"
						name="delete-password"
						type="password"
						autoComplete="current-password"
						value={props.password}
						onChange={(event) => props.onPasswordChange(event.target.value)}
						aria-invalid={props.passwordError ? true : undefined}
						aria-describedby={
							props.passwordError ? "delete-password-error" : undefined
						}
						className={`${inputClass} ${props.passwordError ? "border-red-600 dark:border-red-400" : "border-slate-300 dark:border-slate-700"}`}
					/>
					{props.passwordError ? (
						<p
							id="delete-password-error"
							role="alert"
							className="mt-1 text-xs text-red-700 dark:text-red-300"
						>
							{props.passwordError}
						</p>
					) : null}
					{props.formError ? (
						<Notice kind="error">{props.formError}</Notice>
					) : null}
					<div className="mt-5 flex flex-wrap justify-end gap-2">
						<button
							type="button"
							onClick={props.onCancel}
							disabled={props.pending}
							className={secondaryButton}
						>
							Cancel
						</button>
						<button
							type="submit"
							disabled={
								!props.canSubmit ||
								props.pending ||
								props.summary.status !== "ready"
							}
							className="inline-flex items-center justify-center rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-700 dark:hover:bg-red-600"
						>
							{props.pending ? "Deleting…" : "Delete account permanently"}
						</button>
					</div>
				</form>
			</dialog>
		</>
	);
}
