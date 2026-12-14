import type { QueueCounts, QueueStatusFilter } from "@app/scheduler";

const TABS: { key: QueueStatusFilter; label: string }[] = [
	{ key: "all", label: "All" },
	{ key: "scheduled", label: "Scheduled" },
	{ key: "failed", label: "Failed" },
	{ key: "published", label: "Published" },
];

/** The status filter: buttons with `aria-pressed`, each with its count. */
export function QueueTabs(props: {
	status: QueueStatusFilter;
	counts: QueueCounts;
	onSelect: (status: QueueStatusFilter) => void;
}) {
	return (
		<fieldset className="m-0 mb-4 min-w-0 border-0 p-0">
			<legend className="sr-only">Filter posts by status</legend>
			<div className="flex gap-1 overflow-x-auto p-0.5">
				{TABS.map((tab) => {
					const pressed = props.status === tab.key;
					return (
						<button
							key={tab.key}
							type="button"
							aria-pressed={pressed}
							onClick={() => props.onSelect(tab.key)}
							className={`rounded-full px-3 py-1 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${pressed ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900" : "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"}`}
						>
							{tab.label}{" "}
							<span className="opacity-80">{props.counts[tab.key]}</span>
						</button>
					);
				})}
			</div>
		</fieldset>
	);
}
