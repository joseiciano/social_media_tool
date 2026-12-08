import { providerDisplayName } from "@app/connections/result-codes";
import type { ChannelCardData } from "../server/channels";

/** A compact channel card: platform, handle, status and the basic counters. Ticket 06 adds the rest. */
export function ChannelCard(props: { channel: ChannelCardData }) {
	const { channel } = props;
	const connected = channel.status === "active";
	return (
		<li className="rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900">
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<p className="font-semibold">
						{providerDisplayName(channel.platform)}
					</p>
					<p className="truncate text-slate-600 dark:text-slate-400">
						{channel.handle}
					</p>
				</div>
				<span
					className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${connected ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100"}`}
				>
					{connected ? "Connected" : "Reconnect needed"}
				</span>
			</div>
			<div className="mt-3 space-y-0.5 text-xs text-slate-600 dark:text-slate-400">
				<p>
					<span className="sr-only">Publishes via </span>API
				</p>
				<p>0 queued</p>
				<p>Not synced yet</p>
			</div>
		</li>
	);
}
