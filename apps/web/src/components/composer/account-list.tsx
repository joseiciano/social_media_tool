import { providerDisplayName } from "@app/connections/result-codes";
import type { ComposerAccount } from "../../server/posts";
import { PlatformBadge } from "../channels/platform-badge";

/** The accounts of the profile as a checkbox list: badge, platform, handle and "via Buffer". */
export function AccountList(props: {
	accounts: ComposerAccount[];
	chosen: string[];
	onToggle: (channelId: string, checked: boolean) => void;
}) {
	return (
		<fieldset className="m-0 min-w-0 border-0 p-0">
			<legend className="text-sm font-medium">Accounts</legend>
			{props.accounts.length === 0 ? (
				<p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
					No accounts in this profile.
				</p>
			) : (
				<ul className="mt-2 space-y-1">
					{props.accounts.map((account) => (
						<li key={account.id}>
							<label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800">
								<input
									type="checkbox"
									name="account"
									value={account.id}
									checked={props.chosen.includes(account.id)}
									onChange={(event) =>
										props.onToggle(account.id, event.currentTarget.checked)
									}
									className="h-4 w-4 accent-indigo-600"
								/>
								<PlatformBadge platform={account.platform} size="sm" />
								<span>{providerDisplayName(account.platform)}</span>
								<span className="min-w-0 flex-1 truncate text-xs text-slate-600 dark:text-slate-400">
									{account.handle}
								</span>
								{account.publishVia === "buffer" ? (
									<span className="text-[11px] text-slate-600 dark:text-slate-400">
										via Buffer
									</span>
								) : null}
							</label>
						</li>
					))}
				</ul>
			)}
		</fieldset>
	);
}
