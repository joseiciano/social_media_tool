import type { ReactNode, Ref } from "react";

/** Title, the description of the current view and the upload control. */
export function MediaHeader(props: {
	profileLabel: string;
	headingRef?: Ref<HTMLHeadingElement>;
	children?: ReactNode;
}) {
	return (
		<div className="mb-6 flex flex-wrap items-start justify-between gap-3">
			<div>
				<h1
					ref={props.headingRef}
					tabIndex={-1}
					className="text-2xl font-semibold focus:outline-none"
				>
					Media
				</h1>
				<p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
					Videos in {props.profileLabel}. Each video is checked against each
					platform's limits.
				</p>
			</div>
			{props.children}
		</div>
	);
}
