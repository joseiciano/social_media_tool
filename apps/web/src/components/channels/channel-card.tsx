import { providerDisplayName } from "@app/connections/result-codes";
import type { ChannelCardData } from "../../server/channels";
import { Icon } from "../icon";
import { PlatformBadge } from "./platform-badge";
import { ReconnectButton } from "./reconnect-button";

/**
 * A compact channel card: platform, account, status, API or Buffer, queued posts and last sync.
 * Selecting it opens the side panel. Reconnect is a separate control, so the card never nests one
 * control in another.
 */
export function ChannelCard(props: {
	channel: ChannelCardData;
	/** True while changes to this account are staged in the side panel. */
	staged?: boolean;
	onSelect: (channel: ChannelCardData) => void;
}) {
	const { channel } = props;
	const connected = channel.status === "active";
	const platform = providerDisplayName(channel.platform);
	return (
		<li
			data-staged={props.staged ? "true" : undefined}
			className={`rounded-lg border bg-white text-sm dark:bg-slate-900 ${props.staged ? "border-2 border-indigo-600 dark:border-indigo-400" : connected ? "border-slate-200 dark:border-slate-800" : "border-amber-400 dark:border-amber-500"}`}
		>
			<button
				type="button"
				aria-haspopup="dialog"
				onClick={() => props.onSelect(channel)}
				className="block w-full rounded-lg p-3 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-indigo-600 dark:hover:bg-slate-800"
			>
				<span className="flex items-start gap-3">
					<PlatformBadge platform={channel.platform} />
					<span className="block min-w-0 flex-1">
						<span className="block font-medium">{platform}</span>
						{props.staged ? (
							<span className="sr-only">Changes not saved</span>
						) : null}
						<span className="block truncate text-xs text-slate-600 dark:text-slate-400">
							{channel.handle}
						</span>
					</span>
				</span>
				<span className="mt-3 flex items-center justify-between gap-2">
					<span
						className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${connected ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100" : "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100"}`}
					>
						{connected ? null : (
							<Icon name="warn" className="h-3 w-3 shrink-0" />
						)}
						{connected ? "Connected" : "Reconnect needed"}
					</span>
					<span className="text-xs text-slate-600 dark:text-slate-400">
						<span className="sr-only">Publishes via </span>
						{channel.publishVia === "buffer" ? "Buffer" : "API"}
					</span>
				</span>
				<span className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
					<span>{channel.queuedPosts} queued</span>
					<span className="truncate">{channel.lastSync}</span>
				</span>
			</button>
			{connected ? null : (
				<div className="px-3 pb-3">
					<ReconnectButton
						channel={channel}
						className="rounded-md border border-amber-400 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-amber-500 dark:bg-amber-950 dark:text-amber-100 dark:hover:bg-amber-900"
					/>
				</div>
			)}
		</li>
	);
}
