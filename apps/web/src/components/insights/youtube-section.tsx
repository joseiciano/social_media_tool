import { providerDisplayName } from "@app/connections/result-codes";
import {
	AUDIENCE_GENDERS,
	AUDIENCE_HIDDEN_TEXT,
	AUDIENCE_NONE_TEXT,
	audienceTable,
	audienceTitle,
	dayLabelWithYear,
	formatDuration,
	formatPercent,
	formatWatchTime,
	GENDER_LABELS,
	NO_NUMBER,
	YOUTUBE_TILE_LABELS,
	YOUTUBE_TITLE,
} from "@app/insights/format";
import type {
	InsightsYoutube,
	InsightsYoutubeChannel,
} from "../../server/insights";
import { PlatformBadge } from "../channels/platform-badge";

const HEAD = "px-4 py-2 font-medium";

function Figure(props: { value: string }) {
	if (props.value === NO_NUMBER) {
		return (
			<>
				<span aria-hidden="true">{NO_NUMBER}</span>
				<span className="sr-only">No data</span>
			</>
		);
	}
	return <>{props.value}</>;
}

function Cell(props: { percent: number | null; peak: number }) {
	if (props.percent === null) {
		return (
			<td className="relative px-4 py-2 text-right tabular-nums">
				<span aria-hidden="true">{NO_NUMBER}</span>
				<span className="sr-only">No data</span>
			</td>
		);
	}
	const width = props.peak > 0 ? (props.percent / props.peak) * 100 : 0;
	return (
		<td className="px-4 py-2 text-right tabular-nums">
			<div className="relative">
				<span
					data-audience-bar
					aria-hidden="true"
					className="absolute inset-y-0 right-0 min-w-0.5 rounded-sm bg-indigo-100 dark:bg-indigo-900"
					style={{ width: `${Math.min(100, Math.max(0, width))}%` }}
				/>
				<span className="relative">{formatPercent(props.percent)}</span>
			</div>
		</td>
	);
}

/**
 * One channel's audience: age groups as rows, genders as columns. Each cell is its number with a
 * plain bar behind it, scaled to the largest cell of this table. Tables are never merged.
 */
function AudienceTable(props: { channel: InsightsYoutubeChannel }) {
	const { channel } = props;
	const headingId = `insights-audience-${channel.channelId}`;
	const rows = audienceTable(channel.audience ?? []);
	const peak = Math.max(
		0,
		...rows.flatMap((row) => AUDIENCE_GENDERS.map((g) => row.cells[g] ?? 0)),
	);
	const title = audienceTitle(
		channel.day === null ? null : dayLabelWithYear(channel.day),
	);
	return (
		<div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-800">
			<h3
				id={headingId}
				className="flex flex-wrap items-center gap-x-2 px-4 text-sm font-semibold"
			>
				<span className="flex items-center gap-2 whitespace-nowrap">
					<PlatformBadge platform="youtube" size="sm" />
					{providerDisplayName("youtube")}
					<span className="font-normal text-slate-600 dark:text-slate-400">
						{channel.handle}
					</span>
				</span>
				<span className="font-normal">{title}</span>
			</h3>
			{channel.audience === null || rows.length === 0 ? (
				<p className="mt-2 px-4 text-sm text-slate-600 dark:text-slate-400">
					{channel.audience === null
						? AUDIENCE_NONE_TEXT
						: AUDIENCE_HIDDEN_TEXT}
				</p>
			) : (
				<section
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard user scrolls the table sideways
					tabIndex={0}
					aria-labelledby={headingId}
					className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600"
				>
					<table
						aria-labelledby={headingId}
						className="mt-2 w-full min-w-[28rem] text-sm"
					>
						<thead className="text-left text-xs text-slate-600 dark:text-slate-400">
							<tr>
								<th scope="col" className={HEAD}>
									Age group
								</th>
								{AUDIENCE_GENDERS.map((gender) => (
									<th key={gender} scope="col" className={`${HEAD} text-right`}>
										{GENDER_LABELS[gender]}
									</th>
								))}
							</tr>
						</thead>
						<tbody className="divide-y divide-slate-200 dark:divide-slate-800">
							{rows.map((row) => (
								<tr key={row.ageGroup}>
									<th
										scope="row"
										className="px-4 py-2 text-left font-normal tabular-nums"
									>
										{row.label}
									</th>
									{AUDIENCE_GENDERS.map((gender) => (
										<Cell
											key={gender}
											percent={row.cells[gender]}
											peak={peak}
										/>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</section>
			)}
		</div>
	);
}

/**
 * The YouTube section: watch time, average view duration, average share viewed, then one audience
 * table for each YouTube channel. Averages are weighted by views, so a popular video counts more.
 */
export function YoutubeSection(props: { youtube: InsightsYoutube }) {
	const { youtube } = props;
	const tiles = [
		{
			label: YOUTUBE_TILE_LABELS.watchTime,
			value: formatWatchTime(youtube.watchMinutes),
		},
		{
			label: YOUTUBE_TILE_LABELS.averageDuration,
			value: formatDuration(youtube.averageViewSeconds),
		},
		{
			label: YOUTUBE_TILE_LABELS.averageViewed,
			value: formatPercent(youtube.averageViewPercent),
		},
	];
	return (
		<section
			aria-labelledby="insights-youtube"
			className="mt-4 rounded-lg border border-slate-200 bg-white py-4 dark:border-slate-800 dark:bg-slate-900"
		>
			<h2 id="insights-youtube" className="px-4 text-sm font-semibold">
				{YOUTUBE_TITLE}
			</h2>
			<dl className="mt-2 grid grid-cols-1 gap-3 px-4 sm:grid-cols-3">
				{tiles.map((tile) => (
					<div
						key={tile.label}
						className="rounded-lg border border-slate-200 p-4 dark:border-slate-800"
					>
						<dt className="text-xs text-slate-600 dark:text-slate-400">
							{tile.label}
						</dt>
						<dd className="mt-1 text-2xl font-semibold tabular-nums">
							<Figure value={tile.value} />
						</dd>
					</div>
				))}
			</dl>
			{youtube.channels.map((channel) => (
				<AudienceTable key={channel.channelId} channel={channel} />
			))}
		</section>
	);
}
