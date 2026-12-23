import {
	barTitle,
	chartLabel,
	dayLabel,
	VIEWS_CHART_CAPTION,
	VIEWS_CHART_TITLE,
} from "@app/insights/format";
import type { InsightsDay } from "../../server/insights";

const PLOT_HEIGHT = 128;
const MAX_BAR_PERCENT = 3;

/**
 * Views by publish day: one bar for each day with a post, scaled to the peak. The readings are
 * counts so far, so a bar is the total views of the posts published that day. Plain SVG; the
 * `aria-label` and the By post table are the text alternative.
 */
export function ViewsChart(props: { days: InsightsDay[] }) {
	const { days } = props;
	const peak = Math.max(1, ...days.map((entry) => entry.views ?? 0));
	const slot = 100 / Math.max(days.length, 1);
	const barWidth = Math.min(slot * 0.8, MAX_BAR_PERCENT);
	const first = days[0];
	const last = days[days.length - 1];
	return (
		<section className="mt-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
			<h2 id="insights-views-chart" className="text-sm font-semibold">
				{VIEWS_CHART_TITLE}
			</h2>
			<p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
				{VIEWS_CHART_CAPTION}
			</p>
			<svg
				role="img"
				aria-label={chartLabel(days)}
				width="100%"
				height={PLOT_HEIGHT}
				className="mt-3 block w-full"
			>
				{days.map((entry, index) => {
					if (entry.posts === 0) return null;
					const unread = entry.views === null;
					const height = unread
						? 3
						: Math.max(2, ((entry.views ?? 0) / peak) * (PLOT_HEIGHT - 4));
					return (
						<rect
							key={entry.day}
							x={`${index * slot + (slot - barWidth) / 2}%`}
							width={`${barWidth}%`}
							y={PLOT_HEIGHT - 1 - height}
							height={height}
							rx={2}
							className={
								unread
									? "fill-slate-400 dark:fill-slate-600"
									: "fill-indigo-600 dark:fill-indigo-400"
							}
						>
							<title>{barTitle(entry)}</title>
						</rect>
					);
				})}
				<line
					x1="0"
					x2="100%"
					y1={PLOT_HEIGHT - 0.5}
					y2={PLOT_HEIGHT - 0.5}
					className="stroke-slate-300 dark:stroke-slate-700"
				/>
			</svg>
			{first && last ? (
				<div
					aria-hidden="true"
					className="mt-1 flex justify-between text-xs text-slate-600 dark:text-slate-400"
				>
					<span>{dayLabel(first.day)}</span>
					<span>{dayLabel(last.day)}</span>
				</div>
			) : null}
		</section>
	);
}
