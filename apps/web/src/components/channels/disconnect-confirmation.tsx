import { providerDisplayName } from "@app/connections/result-codes";
import { useEffect, useId, useRef } from "react";
import type { ChannelCardData } from "../../server/channels";

/** "<n> scheduled posts to this account are cancelled." Empty when no scheduler reports a count. */
export function cancelledPostsSentence(
	queuedPosts: number,
	showQueuedPosts: boolean,
): string | null {
	if (!showQueuedPosts) return null;
	return queuedPosts === 1
		? "1 scheduled post to this account is cancelled."
		: `${queuedPosts} scheduled posts to this account are cancelled.`;
}

/**
 * The confirmation before a channel is removed. Cancel has the focus when it opens, so Enter never
 * disconnects by accident. A provider that cannot revoke gets the line that tells the user how to
 * remove access at the platform.
 */
export function DisconnectConfirmation(props: {
	channel: ChannelCardData;
	showQueuedPosts: boolean;
	pending: boolean;
	error: string | null;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	const { channel } = props;
	const platform = providerDisplayName(channel.platform);
	const headingId = useId();
	const cancelRef = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		cancelRef.current?.focus();
	}, []);
	const cancelled = cancelledPostsSentence(
		channel.queuedPosts,
		props.showQueuedPosts,
	);
	return (
		<section
			aria-labelledby={headingId}
			className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-950 dark:border-red-800 dark:bg-red-950 dark:text-red-50"
		>
			<h3 id={headingId} className="font-semibold">
				Disconnect {platform} {channel.handle}?
			</h3>
			<p className="mt-2">
				{cancelled ? `${cancelled} ` : null}Posts already published stay on{" "}
				{platform}.
			</p>
			{channel.revokes ? null : (
				<p className="mt-2">
					We delete our copy of the sign-in. To remove our access at {platform}{" "}
					now, remove the app in your {platform} settings.
				</p>
			)}
			{props.error ? (
				<p role="alert" className="mt-2 font-medium">
					{props.error}
				</p>
			) : null}
			<div className="mt-4 flex gap-2">
				<button
					type="button"
					disabled={props.pending}
					onClick={props.onConfirm}
					className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:opacity-60 dark:bg-red-600 dark:hover:bg-red-500"
				>
					{props.pending ? "Disconnecting" : "Disconnect"}
				</button>
				<button
					ref={cancelRef}
					type="button"
					disabled={props.pending}
					onClick={props.onCancel}
					className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
				>
					Cancel
				</button>
			</div>
		</section>
	);
}
