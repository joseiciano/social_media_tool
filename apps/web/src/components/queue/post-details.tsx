import { providerDisplayName } from "@app/connections/result-codes";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { getPost, type PostDetails } from "../../server/posts";
import { PlatformBadge } from "../channels/platform-badge";
import { SidePanel } from "../channels/side-panel";
import { DOT_CLASS, GRADIENT_CLASS } from "../media/profile-color";
import { ClientDateTime } from "./client-time";
import {
	type DetailRow,
	detailRows,
	detailWarning,
	externalLinkOf,
	viewLabel,
} from "./details-model";
import { StatusPill } from "./status-pill";

const REFETCH_MS = 10_000;

function focusHeading(): HTMLElement | null {
	return document.querySelector<HTMLElement>("main h1");
}

function Row(props: { row: DetailRow; post: PostDetails }) {
	const { row, post } = props;
	return (
		<div className="flex justify-between gap-4 py-1.5">
			<dt className="text-slate-600 dark:text-slate-400">{row.label}</dt>
			<dd className="min-w-0 text-right break-words">
				{row.kind === "text" ? row.text : null}
				{row.kind === "code" ? (
					<code className="text-xs break-all">{row.text}</code>
				) : null}
				{row.kind === "time" ? <ClientDateTime iso={row.iso} /> : null}
				{row.kind === "profile" ? (
					<span className="inline-flex items-center gap-1.5">
						<span
							aria-hidden="true"
							className={`inline-block h-2 w-2 rounded-full ${DOT_CLASS[post.profile.color]}`}
						/>
						{post.profile.name}
					</span>
				) : null}
			</dd>
		</div>
	);
}

function Body(props: { post: PostDetails }) {
	const { post } = props;
	const warning = detailWarning(post);
	const link = externalLinkOf(post.externalUrl);
	return (
		<>
			<div className="flex gap-4">
				<span
					aria-hidden="true"
					className={`h-24 w-16 shrink-0 rounded bg-gradient-to-br ${GRADIENT_CLASS[post.profile.color]}`}
				/>
				<div className="min-w-0">
					<p className="text-sm break-words">{post.caption}</p>
					<p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
						<PlatformBadge platform={post.account.platform} size="sm" />
						<span>{providerDisplayName(post.account.platform)}</span>
						<span>{post.account.handle}</span>
					</p>
					<div className="mt-2">
						<StatusPill status={post.status} />
					</div>
				</div>
			</div>
			{warning ? (
				<p
					className={`mt-3 text-sm ${post.status === "failed" ? "text-red-800 dark:text-red-300" : "text-amber-900 dark:text-amber-200"}`}
				>
					{warning}
				</p>
			) : null}
			<dl className="mt-4 divide-y divide-slate-100 text-sm dark:divide-slate-800">
				{detailRows(post).map((row) => (
					<Row key={row.key} row={row} post={post} />
				))}
				{link && "href" in link ? (
					<div className="flex justify-between gap-4 py-1.5">
						<dt className="text-slate-600 dark:text-slate-400">Link</dt>
						<dd>
							<a
								href={link.href}
								target="_blank"
								rel="noopener noreferrer"
								className="font-medium text-indigo-700 underline hover:no-underline dark:text-indigo-300"
							>
								{viewLabel(post)}
								<span className="sr-only"> (opens in a new tab)</span>
							</a>
						</dd>
					</div>
				) : null}
				{link && "text" in link ? (
					<div className="flex justify-between gap-4 py-1.5">
						<dt className="text-slate-600 dark:text-slate-400">Link</dt>
						<dd className="min-w-0 text-right text-xs break-all">
							{link.text}
						</dd>
					</div>
				) : null}
			</dl>
		</>
	);
}

/**
 * The details of one post, opened by the `post` search parameter. The dialog stays mounted so it
 * can return focus; the post loads while it is open and reloads every 10 s while it publishes.
 */
export function PostDetailsDialog(props: {
	postId: string | undefined;
	onClose: () => void;
}) {
	const { postId, onClose } = props;
	const [shown, setShown] = useState(postId);
	if (postId !== undefined && postId !== shown) setShown(postId);
	const { data, isPending, isError } = useQuery({
		queryKey: ["post", shown],
		queryFn: () => getPost({ data: { postId: shown ?? "" } }),
		enabled: shown !== undefined,
		staleTime: 0,
		gcTime: 0,
		refetchInterval: (query) =>
			query.state.data?.status === "publishing" ? REFETCH_MS : false,
	});
	return (
		<SidePanel
			open={postId !== undefined}
			title="Post details"
			onClose={onClose}
			placement="center"
			fallbackFocus={focusHeading}
		>
			<div aria-live="polite">
				{isPending ? (
					<p className="text-sm text-slate-600 dark:text-slate-400">
						Loading the post.
					</p>
				) : null}
				{!isPending && data === null ? (
					<p className="text-sm">This post was not found.</p>
				) : null}
				{data ? <Body post={data} /> : null}
			</div>
			{isError ? (
				<p role="alert" className="text-sm text-red-800 dark:text-red-300">
					The post could not be loaded. Close this and try again.
				</p>
			) : null}
			<div className="mt-5 flex flex-wrap justify-end gap-2">
				<button
					type="button"
					onClick={onClose}
					className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
				>
					Close
				</button>
			</div>
		</SidePanel>
	);
}
