import type { QueuePost } from "../../server/posts";
import { STATUS_LABEL } from "./queue-model";

const STYLE: Record<QueuePost["status"], string> = {
	scheduled:
		"bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
	publishing:
		"bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
	published:
		"bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100",
	failed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-100",
	cancelled:
		"bg-slate-100 text-slate-700 line-through dark:bg-slate-800 dark:text-slate-300",
};

/** The status as a word: color alone never says it. */
export function StatusPill(props: { status: QueuePost["status"] }) {
	return (
		<span
			className={`inline-block shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STYLE[props.status]}`}
		>
			{STATUS_LABEL[props.status]}
		</span>
	);
}
