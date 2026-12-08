import { providerDisplayName } from "@app/connections/result-codes";
import type { ChannelCardData } from "../../server/channels";
import { PlatformBadge } from "./platform-badge";

/** A compact channel card: platform, account, status, API or Buffer, queued posts and last sync. */
export function ChannelCard(props: { channel: ChannelCardData }) {
	const { channel } = props;
	const connected = channel.status === "active";
	return (
		<li
			className={`rounded-lg border bg-white p-3 text-sm dark:bg-slate-900 ${connected ? "border-slate-200 dark:border-slate-800" : "border-amber-400 dark:border-amber-500"}`}
		>
			<div className="flex items-start gap-3">
				<PlatformBadge platform={channel.platform} />
				<div className="min-w-0 flex-1">
					<p className="font-medium">{providerDisplayName(channel.platform)}</p>
					<p className="truncate text-xs text-slate-600 dark:text-slate-400">
						{channel.handle}
					</p>
				</div>
			</div>
			<div className="mt-3 flex items-center justify-between gap-2">
				<span
					className={`rounded-full px-2 py-0.5 text-xs font-medium ${connected ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100"}`}
				>
					{connected ? "Connected" : "Reconnect needed"}
				</span>
				<span className="text-xs text-slate-600 dark:text-slate-400">
					<span className="sr-only">Publishes via </span>
					{channel.publishVia === "buffer" ? "Buffer" : "API"}
				</span>
			</div>
			<div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
				<span>{channel.queuedPosts} queued</span>
				<span className="truncate">{channel.lastSync}</span>
			</div>
		</li>
	);
}
