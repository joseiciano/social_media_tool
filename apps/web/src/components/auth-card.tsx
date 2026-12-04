import type { ReactNode } from "react";
import { ThemeSwitch } from "./theme-switch";

type AuthCardProps = {
	title: string;
	footer?: ReactNode;
	children: ReactNode;
};

export function AuthCard({ title, footer, children }: AuthCardProps) {
	return (
		<main className="grid min-h-screen place-items-center px-4 py-10">
			<div className="absolute top-4 right-4">
				<ThemeSwitch />
			</div>
			<div className="w-full max-w-sm">
				<div className="flex items-center justify-center gap-2 font-semibold">
					<span
						aria-hidden="true"
						className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-sm text-white"
					>
						S
					</span>
					<span>Scheduler</span>
				</div>
				<div className="mt-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
					<h1 className="text-xl font-semibold">{title}</h1>
					{children}
				</div>
				{footer ? (
					<p className="mt-4 text-center text-sm text-slate-600 dark:text-slate-400">
						{footer}
					</p>
				) : null}
			</div>
		</main>
	);
}
