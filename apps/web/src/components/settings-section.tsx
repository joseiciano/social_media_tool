import type { ReactNode } from "react";

type SettingsSectionProps = {
	id: string;
	title: string;
	description?: string;
	children: ReactNode;
};

/** One bordered card on the Settings page. Ticket 17 adds the Delete account section the same way. */
export function SettingsSection(props: SettingsSectionProps) {
	const headingId = `settings-${props.id}`;
	return (
		<section
			aria-labelledby={headingId}
			className="mb-6 rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
		>
			<div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
				<h2 id={headingId} className="font-semibold">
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
