import type { Profile } from "@app/workspace";
import { useLinkProps } from "@tanstack/react-router";
import { profileSearch } from "../lib/search-schema";

const DOT_CLASS: Record<Profile["color"], string> = {
	emerald: "bg-emerald-500",
	violet: "bg-violet-500",
	amber: "bg-amber-500",
	sky: "bg-sky-500",
	rose: "bg-rose-500",
};

const ROW_CLASS = "flex items-center gap-2 rounded-md px-3 py-1.5 text-sm";
const IDLE_CLASS =
	"text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800";
const SELECTED_CLASS =
	"bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900";

function Row(props: {
	profile: string;
	selected: boolean;
	label: string;
	count?: number;
	dot: string;
}) {
	// Link marks any matching route aria-current="page"; the selection is the profile, so set it after the spread.
	const linkProps = useLinkProps({
		to: ".",
		search: (prev) => ({ ...prev, ...profileSearch(props.profile) }),
	});
	return (
		<li>
			<a
				{...linkProps}
				aria-current={props.selected ? "true" : undefined}
				className={`${ROW_CLASS} ${props.selected ? SELECTED_CLASS : IDLE_CLASS}`}
			>
				<span
					aria-hidden="true"
					className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${props.dot}`}
				/>
				<span className="flex-1 truncate">{props.label}</span>
				{props.count === undefined ? null : (
					<span className="text-xs opacity-70">{props.count}</span>
				)}
			</a>
		</li>
	);
}

/** "All profiles" and each profile with its color dot and account count; the selected one is highlighted. */
export function ProfileList(props: { profiles: Profile[]; selected: string }) {
	return (
		<div>
			<h2 className="px-3 text-xs font-semibold tracking-wide text-slate-600 uppercase dark:text-slate-400">
				Profiles
			</h2>
			<ul aria-label="Show profile" className="mt-2 space-y-0.5">
				<Row
					profile="all"
					selected={props.selected === "all"}
					label="All profiles"
					dot="border-2 border-slate-400"
				/>
				{props.profiles.map((profile) => (
					<Row
						key={profile.id}
						profile={profile.id}
						selected={props.selected === profile.id}
						label={profile.name}
						count={profile.accountCount}
						dot={DOT_CLASS[profile.color]}
					/>
				))}
			</ul>
		</div>
	);
}
