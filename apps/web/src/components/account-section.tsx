import { Notice } from "./notice";
import { SettingsSection } from "./settings-section";

type AccountSectionProps = {
	email: string;
	resetEnabled: boolean;
	resetPending: boolean;
	resetMessage: { kind: "ok" | "error"; text: string } | null;
	signOutError: string | null;
	onReset: () => void;
	onSignOut: () => void;
};

const BUTTON_CLASS =
	"inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800";

export function AccountSection(props: AccountSectionProps) {
	return (
		<SettingsSection id="account" title="Account">
			<dl className="text-sm">
				<div className="flex flex-wrap justify-between gap-2">
					<dt className="text-slate-600 dark:text-slate-400">Email</dt>
					<dd className="font-medium break-all">{props.email}</dd>
				</div>
			</dl>
			<div className="mt-4 flex flex-wrap gap-2">
				{props.resetEnabled ? (
					<button
						type="button"
						disabled={props.resetPending}
						onClick={props.onReset}
						className={BUTTON_CLASS}
					>
						Reset password
					</button>
				) : null}
				<button
					type="button"
					onClick={props.onSignOut}
					className={BUTTON_CLASS}
				>
					Sign out
				</button>
			</div>
			{props.signOutError ? (
				<Notice kind="error">{props.signOutError}</Notice>
			) : null}
			{props.resetMessage ? (
				<Notice kind={props.resetMessage.kind}>
					{props.resetMessage.text}
				</Notice>
			) : null}
		</SettingsSection>
	);
}
