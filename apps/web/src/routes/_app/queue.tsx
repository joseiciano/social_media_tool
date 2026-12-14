import {
	QUEUE_WINDOW_DAYS,
	QUEUE_WINDOW_MAX_DAYS,
	QUEUE_WINDOW_STEP_DAYS,
	type QueueStatusFilter,
} from "@app/scheduler/queue-window";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { scheduledMessage } from "../../components/composer/composer-model";
import { EmptyState } from "../../components/empty-state";
import { NewPostLink } from "../../components/new-post-link";
import { DayList } from "../../components/queue/day-list";
import { PostDetailsDialog } from "../../components/queue/post-details";
import {
	queueRefetchInterval,
	statusChanges,
	summaryLine,
	untilNextDueSoon,
} from "../../components/queue/queue-model";
import { QueueTabs } from "../../components/queue/queue-tabs";
import { LiveMessage, type PageMessage } from "../../components/result-message";
import { QueueSearch } from "../../lib/search-schema";
import { listPosts, type QueuePost } from "../../server/posts";

export const Route = createFileRoute("/_app/queue")({
	validateSearch: QueueSearch,
	loaderDeps: ({ search }) => ({
		profile: search.profile,
		status: search.status,
		since: search.since,
		scheduled: search.scheduled,
	}),
	loader: async ({ deps, context }) => {
		const data = await listPosts({ data: deps });
		context.queryClient.setQueryData(queueKey(deps), data);
		return data;
	},
	component: QueuePage,
});

type Deps = { profile?: string; status?: string; since?: number };

function queueKey(deps: Deps) {
	return [
		"queue",
		deps.profile ?? "all",
		deps.status ?? "all",
		deps.since ?? QUEUE_WINDOW_DAYS,
	] as const;
}

function QueuePage() {
	const initial = Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { profiles } = Route.useRouteContext();
	const deps = {
		profile: search.profile,
		status: search.status,
		since: search.since,
	};
	const status: QueueStatusFilter = search.status ?? "all";
	const since = search.since ?? QUEUE_WINDOW_DAYS;
	const { data, refetch } = useQuery({
		queryKey: queueKey(deps),
		queryFn: () => listPosts({ data: deps }),
		initialData: initial,
		staleTime: 5_000,
		refetchInterval: (query) => queueRefetchInterval(query.state.data?.active),
		refetchIntervalInBackground: false,
	});
	const heading = useRef<HTMLHeadingElement | null>(null);
	const [message, setMessage] = useState<PageMessage | null>(null);
	const previous = useRef<QueuePost[]>(data.posts);
	const widened = useRef(false);

	useEffect(() => {
		if (search.scheduled === undefined) return;
		setMessage({ kind: "ok", text: scheduledMessage(search.scheduled) });
		void navigate({
			search: (prev) => ({ ...prev, scheduled: undefined }),
			replace: true,
		});
	}, [search.scheduled, navigate]);

	useEffect(() => {
		const text = statusChanges(previous.current, data.posts);
		previous.current = data.posts;
		if (text) setMessage({ kind: "ok", text });
	}, [data.posts]);

	useEffect(() => {
		const wait = untilNextDueSoon(data.posts, Date.now());
		if (wait === null) return;
		const timer = setTimeout(
			() => {
				if (document.visibilityState === "visible") void refetch();
			},
			Math.min(wait, 2 ** 31 - 1),
		);
		return () => clearTimeout(timer);
	}, [data.posts, refetch]);

	useEffect(() => {
		if (widened.current && data.older === 0) {
			widened.current = false;
			heading.current?.focus();
		}
	}, [data.older]);

	const selectedProfile = profiles.find((p) => p.id === search.profile);
	const showProfile = selectedProfile === undefined;

	const showOlder = () => {
		widened.current = true;
		const next = since + QUEUE_WINDOW_STEP_DAYS;
		setMessage({
			kind: "ok",
			text: `Showing published and cancelled posts of the last ${next} days.`,
		});
		void navigate({
			search: (prev) => ({ ...prev, since: next, post: undefined }),
			replace: true,
		});
	};

	const closeDetails = () =>
		void navigate({
			search: (prev) => ({ ...prev, post: undefined }),
			replace: true,
		});

	return (
		<>
			<PostDetailsDialog postId={search.post} onClose={closeDetails} />
			<h1
				ref={heading}
				tabIndex={-1}
				className="mb-1 text-2xl font-semibold focus:outline-none"
			>
				Queue
			</h1>
			{data.total === 0 && !selectedProfile ? (
				<EmptyState
					icon="queue"
					title="Nothing scheduled"
					description="Your scheduled and published posts show here. Connect a channel and upload a video to schedule your first post."
					action={
						profiles.some((p) => p.accountCount > 0) ? (
							<NewPostLink className="inline-flex items-center gap-2 rounded-lg bg-indigo-700 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600" />
						) : null
					}
				/>
			) : (
				<>
					<p className="mb-6 text-sm text-slate-600 dark:text-slate-400">
						{summaryLine({
							scheduled: data.counts.scheduled,
							accounts: data.scheduledAccounts,
							profileName: selectedProfile?.name ?? null,
							profileCount: profiles.length,
						})}
					</p>
					<LiveMessage message={message} />
					<QueueTabs
						status={status}
						counts={data.counts}
						onSelect={(next) =>
							void navigate({
								search: (prev) => ({
									...prev,
									status: next === "all" ? undefined : next,
									post: undefined,
								}),
							})
						}
					/>
					{data.older > 0 &&
					since + QUEUE_WINDOW_STEP_DAYS <= QUEUE_WINDOW_MAX_DAYS ? (
						<button
							type="button"
							onClick={showOlder}
							className="mb-6 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
						>
							Show older posts
						</button>
					) : null}
					{data.posts.length > 0 ? (
						<DayList posts={data.posts} showProfile={showProfile} />
					) : (
						<p className="py-10 text-center text-sm text-slate-600 dark:text-slate-400">
							No posts match this filter.
						</p>
					)}
				</>
			)}
		</>
	);
}
