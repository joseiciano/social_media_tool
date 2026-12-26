import type { ReactNode } from "react";
import { Icon, type IconName } from "./icon";

export type EmptyStateProps = {
	icon: IconName;
	title: string;
	description: string;
	/** A button or link under the text. */
	action?: ReactNode;
};

export function EmptyState(props: EmptyStateProps) {
	return (
		<div className="mx-auto max-w-md py-20 text-center">
			<div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200">
				<Icon name={props.icon} className="h-7 w-7" />
			</div>
			<h2 className="mt-4 text-lg font-semibold">{props.title}</h2>
			<p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
				{props.description}
			</p>
			{props.action ? <div className="mt-4">{props.action}</div> : null}
		</div>
	);
}
