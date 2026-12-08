import { providerDisplayName } from "@app/connections/result-codes";
import type { ChannelCardData } from "../../server/channels";
import { Icon } from "../icon";
import { PlatformBadge } from "./platform-badge";
import { ReconnectButton } from "./reconnect-button";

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
					className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${connected ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100"}`}
				>
					{connected ? null : <Icon name="warn" className="h-3 w-3 shrink-0" />}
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
			{connected ? null : (
				<div className="mt-3">
					<ReconnectButton
						channel={channel}
						className="rounded-md border border-amber-400 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-amber-500 dark:bg-amber-950 dark:text-amber-100 dark:hover:bg-amber-900"
					/>
				</div>
			)}
		</li>
	);
}
