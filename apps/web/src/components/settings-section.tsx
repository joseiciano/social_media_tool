import type { ReactNode } from "react";

type SettingsSectionProps = {
	id: string;
	title: string;
	description?: string;
	/** Red border and heading for a destructive section. */
	danger?: boolean;
	children: ReactNode;
};

/** One bordered card on the Settings page. */
export function SettingsSection(props: SettingsSectionProps) {
	const danger = props.danger === true;
	const headingId = `settings-${props.id}`;
	return (
		<section
			aria-labelledby={headingId}
			className={`mb-6 rounded-lg border bg-white dark:bg-slate-900 ${danger ? "border-red-300 dark:border-red-900" : "border-slate-200 dark:border-slate-800"}`}
		>
			<div
				className={`border-b px-5 py-4 ${danger ? "border-red-200 dark:border-red-950" : "border-slate-200 dark:border-slate-800"}`}
			>
				<h2
					id={headingId}
					className={`font-semibold ${danger ? "text-red-700 dark:text-red-300" : ""}`}
				>
					{props.title}
				</h2>
				{props.description ? (
					<p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
						{props.description}
					</p>
				) : null}
			</div>
			<div className="px-5 py-4">{props.children}</div>
		</section>
	);
}
