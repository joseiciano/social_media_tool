import { useId } from "react";
import type { ReviewLine } from "./staged-changes";

/** The staged changes with their effects. Nothing is saved until Save; Discard drops them. */
export function ReviewBox(props: {
	lines: ReviewLine[];
	pending: boolean;
	error: string | null;
	onSave: () => void;
	onDiscard: () => void;
}) {
	const headingId = useId();
	return (
		<section
			aria-labelledby={headingId}
			className="mt-4 rounded-lg border border-indigo-300 bg-indigo-50 p-3 text-sm text-indigo-950 dark:border-indigo-500 dark:bg-indigo-950 dark:text-indigo-50"
		>
			<h3 id={headingId} className="font-medium">
				Review changes before you save
			</h3>
			<ul className="mt-1 space-y-1.5">
				{props.lines.map((line) => (
					<li key={line.id}>
						{line.what}
						{line.effect ? (
							<span className="block text-xs text-slate-700 dark:text-slate-300">
								{line.effect}
							</span>
						) : null}
					</li>
				))}
			</ul>
			<p className="mt-2 text-xs text-slate-700 dark:text-slate-300">
				Nothing changes until you save. Closing this panel drops these changes.
			</p>
			{props.error ? (
				<p
					role="alert"
					className="mt-2 font-medium text-red-800 dark:text-red-200"
				>
					{props.error}
				</p>
			) : null}
			<div className="mt-3 flex justify-end gap-2">
				<button
					type="button"
					disabled={props.pending}
					onClick={props.onDiscard}
					className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
				>
					Discard
				</button>
				<button
					type="button"
					disabled={props.pending}
					onClick={props.onSave}
					className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60"
				>
					Save
				</button>
			</div>
		</section>
	);
}
