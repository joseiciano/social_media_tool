import { providerDisplayName } from "@app/connections/result-codes";
import { Link } from "@tanstack/react-router";
import type { QueuePost } from "../../server/posts";
import { PlatformBadge } from "../channels/platform-badge";
import { Icon } from "../icon";
import { DOT_CLASS, GRADIENT_CLASS } from "../media/profile-color";
import { ClientTime } from "./client-time";
import { rowLinkText, warningOf } from "./queue-model";
import { StatusPill } from "./status-pill";

/**
 * One post: time, thumbnail, caption, account line, warning line and status. The caption is the
 * link to the post (`?post=<id>`); it stretches over the whole row, and the Channels link in the
 * warning line sits above it.
 */
export function PostRow(props: { post: QueuePost; showProfile: boolean }) {
	const { post } = props;
	const warning = warningOf(post);
	const platform = providerDisplayName(post.account.platform);
	return (
		<li className="relative flex items-start gap-3 px-3 py-3 hover:bg-slate-50 md:gap-4 md:px-4 dark:hover:bg-slate-800/60">
			<ClientTime
				iso={post.scheduledAt}
				className="w-16 shrink-0 pt-0.5 text-sm tabular-nums text-slate-700 md:w-20 dark:text-slate-300"
			/>
			<span
				aria-hidden="true"
				className={`grid h-12 w-9 shrink-0 place-items-center rounded bg-gradient-to-br text-white/90 ${GRADIENT_CLASS[post.profile.color]}`}
			>
				<Icon name="play" className="h-4 w-4" />
			</span>
			<div className="min-w-0 flex-1">
				<p className="truncate text-sm">
					<Link
						to="/queue"
						search={(previous) => ({ ...previous, post: post.id })}
						className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-indigo-600"
					>
						{rowLinkText(post)}
					</Link>
				</p>
				<p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
					<PlatformBadge platform={post.account.platform} size="sm" />
					<span>{platform}</span>
					<span className="truncate">{post.account.handle}</span>
					{props.showProfile ? (
						<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-1.5 py-px text-[11px] text-slate-800 dark:bg-slate-800 dark:text-slate-200">
							<span
								aria-hidden="true"
								className={`inline-block h-1.5 w-1.5 rounded-full ${DOT_CLASS[post.profile.color]}`}
							/>
							{post.profile.name}
						</span>
					) : null}
					{post.account.publishVia === "buffer" ? (
						<span className="shrink-0 rounded bg-slate-100 px-1 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
							via Buffer
						</span>
					) : null}
				</p>
				{warning?.kind === "failed" ? (
					<p className="mt-1 text-xs text-red-800 dark:text-red-300">
						{warning.text}
					</p>
				) : null}
				{warning?.kind === "processing" ? (
					<p className="mt-1 text-xs text-amber-900 dark:text-amber-200">
						{warning.text}
					</p>
				) : null}
				{warning?.kind === "reconnect" ? (
					<p className="mt-1 text-xs text-amber-900 dark:text-amber-200">
						<Link
							to="/channels"
							search={(previous) => ({
								profile: previous.profile,
								selected: post.account.id,
							})}
							className="relative underline hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
						>
							{warning.lead}
						</Link>
						{warning.rest}
					</p>
				) : null}
			</div>
			<StatusPill status={post.status} />
		</li>
	);
}
