import {
	CAPPED_TEXT,
	DEFAULT_RANGE_DAYS,
	RANGE_DAYS,
	type RangeDays,
	rangeAnnouncement,
	rangeLabel,
	scopeLine,
} from "@app/insights/format";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { EmptyState } from "../../components/empty-state";
import { ChannelTable } from "../../components/insights/channel-table";
import { PostTable } from "../../components/insights/post-table";
import { ProfileTable } from "../../components/insights/profile-table";
import { Tiles } from "../../components/insights/tiles";
import { ViewsChart } from "../../components/insights/views-chart";
import { YoutubeSection } from "../../components/insights/youtube-section";
import { LiveMessage, type PageMessage } from "../../components/result-message";
import { ALL_PROFILES, InsightsSearch } from "../../lib/search-schema";
import { getInsights } from "../../server/insights";

/** The browser's offset from UTC in minutes, east positive; 0 on the server, where no browser exists. */
function browserOffsetMinutes(): number {
	if (typeof window === "undefined") return 0;
	return -new Date().getTimezoneOffset();
}

function insightsKey(profile: string, rangeDays: RangeDays, offset: number) {
	return ["insights", profile, rangeDays, offset] as const;
}

export const Route = createFileRoute("/_app/insights")({
	validateSearch: InsightsSearch,
	loaderDeps: ({ search }) => ({
		profile: search.profile ?? ALL_PROFILES,
		range: search.range ?? DEFAULT_RANGE_DAYS,
	}),
	loader: async ({ deps, context }) => {
		if (!context.profiles.some((p) => p.accountCount > 0)) return null;
		const data = await getInsights({
			data: {
				profile: deps.profile,
				rangeDays: deps.range,
				tzOffsetMinutes: browserOffsetMinutes(),
			},
		});
		context.queryClient.setQueryData(
			insightsKey(deps.profile, deps.range, data.tzOffsetMinutes),
			data,
		);
		return data;
	},
	component: InsightsPage,
});

function InsightsPage() {
	const initial = Route.useLoaderData();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { profiles } = Route.useRouteContext();
	const profile = search.profile ?? ALL_PROFILES;
	const range = search.range ?? DEFAULT_RANGE_DAYS;
	const [message, setMessage] = useState<PageMessage | null>(null);
	const [offset, setOffset] = useState(initial?.tzOffsetMinutes ?? 0);
	useEffect(() => setOffset(browserOffsetMinutes()), []);
	const { data } = useQuery({
		queryKey: insightsKey(profile, range, offset),
		queryFn: () =>
			getInsights({
				data: { profile, rangeDays: range, tzOffsetMinutes: offset },
			}),
		initialData:
			initial && initial.tzOffsetMinutes === offset ? initial : undefined,
		placeholderData: keepPreviousData,
		enabled: initial !== null,
		staleTime: 30_000,
	});
	const shownRange = useRef(data?.rangeDays);
	const loadedRange = data?.rangeDays;
	useEffect(() => {
		if (loadedRange === undefined || shownRange.current === loadedRange) return;
		shownRange.current = loadedRange;
		setMessage({ kind: "ok", text: rangeAnnouncement(loadedRange) });
	}, [loadedRange]);
	const selectedProfile = profiles.find((p) => p.id === search.profile);
	const profileLabel = selectedProfile?.name ?? "All profiles";

	if (!profiles.some((p) => p.accountCount > 0) || !data) {
		return (
			<>
				<h1 className="mb-6 text-2xl font-semibold">Insights</h1>
				<EmptyState
					icon="insights"
					title="No insights yet"
					description="Views, likes and comments for your posts show here after they are published."
				/>
			</>
		);
	}

	const postsTile = data.tiles.find((tile) => tile.key === "posts");
	const noPosts = (postsTile?.value ?? 0) === 0;

	return (
		<>
			<header className="mb-6 flex flex-wrap items-end justify-between gap-3">
				<div>
					<h1 className="text-2xl font-semibold">Insights</h1>
					<p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
						{scopeLine(profileLabel)}
					</p>
				</div>
				<label
					htmlFor="insights-range"
					className="text-sm text-slate-600 dark:text-slate-400"
				>
					Range{" "}
					<select
						id="insights-range"
						value={range}
						onChange={(event) => {
							const next = RANGE_DAYS.find(
								(days) => String(days) === event.target.value,
							);
							if (next === undefined) return;
							void navigate({
								search: (prev) => ({
									...prev,
									range: next === DEFAULT_RANGE_DAYS ? undefined : next,
								}),
							});
						}}
						className="ml-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
					>
						{[
							DEFAULT_RANGE_DAYS,
							...RANGE_DAYS.filter((d) => d !== DEFAULT_RANGE_DAYS),
						].map((days) => (
							<option key={days} value={days}>
								{rangeLabel(days)}
							</option>
						))}
					</select>
				</label>
			</header>
			<LiveMessage message={message} />
			<Tiles tiles={data.tiles} rangeDays={data.rangeDays} />
			{data.capped ? (
				<p className="mt-3 text-xs text-slate-600 dark:text-slate-400">
					{CAPPED_TEXT}
				</p>
			) : null}
			{noPosts ? null : <ViewsChart days={data.days} />}
			{profile === ALL_PROFILES && data.profiles.length > 1 ? (
				<ProfileTable rows={data.profiles} profiles={profiles} />
			) : null}
			<ChannelTable
				rows={data.channels}
				profiles={profiles}
				showProfile={profile === ALL_PROFILES}
				rangeDays={data.rangeDays}
				generatedAt={data.generatedAt}
			/>
			{data.youtube ? <YoutubeSection youtube={data.youtube} /> : null}
			<PostTable
				key={`${profile}-${range}`}
				posts={data.posts}
				channels={data.channels}
				profiles={profiles}
				showProfile={profile === ALL_PROFILES}
				profileLabel={profileLabel}
			/>
		</>
	);
}
