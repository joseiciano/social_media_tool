import type { ComposerAccount, ComposerCheckLine } from "../../server/posts";
import { Icon } from "../icon";

/**
 * One line for each chosen account: a check mark and "Fits <Platform> · 12/500", or a warning and the
 * reason. The list is always in the page, so a screen reader hears the lines change.
 */
export function CheckList(props: {
	accounts: ComposerAccount[];
	lines: ComposerCheckLine[];
}) {
	return (
		<ul aria-live="polite" aria-label="Checks" className="mt-3 space-y-1">
			{props.lines.map((line) => {
				const account = props.accounts.find((a) => a.id === line.channelId);
				return (
					<li
						key={line.channelId}
						className={`flex items-start gap-2 text-xs ${line.ok ? "text-emerald-800 dark:text-emerald-300" : "text-red-800 dark:text-red-300"}`}
					>
						<Icon
							name={line.ok ? "check" : "warn"}
							className="mt-0.5 h-3.5 w-3.5 shrink-0"
						/>
						<span>
							{account ? <strong>{account.handle}: </strong> : null}
							{line.text}
						</span>
					</li>
				);
			})}
		</ul>
	);
}
