import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { profileSearch } from "../lib/search-schema";
import { Icon } from "./icon";
import { Logo } from "./logo";

const NAV_ITEMS = [
	{ to: "/channels", label: "Channels", icon: "channels" },
	{ to: "/queue", label: "Queue", icon: "queue" },
	{ to: "/media", label: "Media", icon: "media" },
	{ to: "/insights", label: "Insights", icon: "insights" },
] as const;

export type SidebarProps = {
	id: string;
	open: boolean;
	/** Extension point: the scheduler module renders its "New post" button here. */
	primaryAction?: ReactNode;
	/** Extension point: the profiles list renders here. The area stays hidden while empty. */
	profiles?: ReactNode;
	account: ReactNode;
	/** The selected `profile` search value; nav links carry it. */
	profile?: string;
};

/** The sidebar content. Below 768px it shows only when `open`; from 768px it is always the 240px column. */
export function Sidebar(props: SidebarProps) {
	return (
		<div
			id={props.id}
			className={`${props.open ? "flex" : "hidden"} flex-col border-b border-slate-200 bg-white px-3 py-4 md:sticky md:top-0 md:h-dvh md:w-60 md:shrink-0 md:overflow-y-auto md:border-r md:border-b-0 dark:border-slate-800 dark:bg-slate-900 md:flex`}
		>
			<div className="mb-6 hidden px-2 md:block">
				<Logo />
			</div>
			<div data-slot="primary-action" className="mb-4 empty:hidden">
				{props.primaryAction}
			</div>
			<nav aria-label="Main">
				<ul className="space-y-1">
					{NAV_ITEMS.map((item) => (
						<li key={item.to}>
							<Link
								to={item.to}
								search={profileSearch(props.profile ?? "all")}
								className="flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
								activeProps={{
									className:
										"bg-indigo-50 text-indigo-700 hover:bg-indigo-50 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/15",
								}}
							>
								<Icon name={item.icon} />
								{item.label}
							</Link>
						</li>
					))}
				</ul>
			</nav>
			<div data-slot="profiles" className="mt-6 empty:hidden">
				{props.profiles}
			</div>
			<div className="mt-6 border-t border-slate-200 pt-3 md:mt-auto dark:border-slate-800">
				{props.account}
			</div>
		</div>
	);
}
