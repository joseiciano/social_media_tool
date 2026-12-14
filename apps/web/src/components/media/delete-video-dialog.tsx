import { type KeyboardEvent, useEffect, useId, useRef } from "react";

const FOCUSABLE = "button:not([disabled])";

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

/**
 * The confirmation before a video is deleted: a modal dialog opened on mount. Cancel has the focus
 * when it opens, so Enter never deletes by accident. Cancel and Escape give focus back to the
 * Delete button that opened it.
 */
export function DeleteVideoDialog(props: {
	name: string;
	pending: boolean;
	error: string | null;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const cancelRef = useRef<HTMLButtonElement | null>(null);
	const openerRef = useRef<HTMLElement | null>(null);
	const titleId = useId();
	const textId = useId();

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		openerRef.current =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		if (!dialog.open) dialog.showModal();
		cancelRef.current?.focus();
		return () => {
			if (dialog.open) dialog.close();
			const opener = openerRef.current;
			if (opener?.isConnected) opener.focus();
		};
	}, []);

	function cancel() {
		if (props.pending) return;
		props.onCancel();
	}

	return (
		<dialog
			ref={dialogRef}
			aria-labelledby={titleId}
			aria-describedby={textId}
			onCancel={(event) => {
				event.preventDefault();
				cancel();
			}}
			onKeyDown={trapTab}
			className="m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
		>
			<div className="p-5">
				<h2 id={titleId} className="text-lg font-semibold">
					Delete video
				</h2>
				<p id={textId} className="mt-2 text-sm">
					Delete <span className="font-medium break-all">{props.name}</span>?
					The video is removed from storage and cannot be recovered.
				</p>
				{props.error ? (
					<p
						role="alert"
						className="mt-3 text-sm font-medium text-red-800 dark:text-red-200"
					>
						{props.error}
					</p>
				) : null}
				<div className="mt-5 flex gap-2">
					<button
						type="button"
						disabled={props.pending}
						onClick={props.onConfirm}
						className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:opacity-60 dark:bg-red-600 dark:hover:bg-red-500"
					>
						{props.pending ? "Deleting" : "Delete"}
					</button>
					<button
						ref={cancelRef}
						type="button"
						disabled={props.pending}
						onClick={cancel}
						className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
					>
						Cancel
					</button>
				</div>
			</div>
		</dialog>
	);
}
