import {
	dayLabel,
	followersLineLabel,
	followersPointTitle,
} from "@app/insights/format";

const WIDTH = 600;
const HEIGHT = 160;
const PAD = 12;

type Point = { day: string; followers: number | null };

/**
 * Followers by day as a plain SVG line. `days` is oldest first. A day with no count leaves a gap
 * in the line. Each point has a `<title>`; the `aria-label` names the first and last value and the
 * table next to the chart has every day.
 */
export function LineChart(props: { days: Point[] }) {
	const known = props.days.filter(
		(d): d is { day: string; followers: number } => d.followers !== null,
	);
	const values = known.map((d) => d.followers);
	const min = Math.min(...values);
	const max = Math.max(...values);
	const span = max - min || 1;
	const count = props.days.length;
	const x = (index: number) =>
		count <= 1 ? WIDTH / 2 : PAD + (index / (count - 1)) * (WIDTH - 2 * PAD);
	const y = (value: number) =>
		max === min
			? HEIGHT / 2
			: HEIGHT - PAD - ((value - min) / span) * (HEIGHT - 2 * PAD);
	const segments: string[] = [];
	let current: string[] = [];
	props.days.forEach((entry, index) => {
		if (entry.followers === null) {
			if (current.length > 1) segments.push(current.join(" "));
			current = [];
			return;
		}
		current.push(`${x(index).toFixed(1)},${y(entry.followers).toFixed(1)}`);
	});
	if (current.length > 1) segments.push(current.join(" "));
	const first = props.days[0];
	const last = props.days[props.days.length - 1];
	return (
		<div>
			<svg
				role="img"
				aria-label={followersLineLabel(props.days)}
				viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
				className="block h-40 w-full"
			>
				<line
					x1="0"
					x2={WIDTH}
					y1={HEIGHT - 0.5}
					y2={HEIGHT - 0.5}
					className="stroke-slate-300 dark:stroke-slate-700"
				/>
				{segments.map((points) => (
					<polyline
						key={points}
						points={points}
						fill="none"
						strokeWidth="2"
						strokeLinejoin="round"
						strokeLinecap="round"
						className="stroke-indigo-600 dark:stroke-indigo-400"
					/>
				))}
				{props.days.map((entry, index) =>
					entry.followers === null ? null : (
						<circle
							key={entry.day}
							cx={x(index)}
							cy={y(entry.followers)}
							r="3"
							className="fill-indigo-600 dark:fill-indigo-400"
						>
							<title>{followersPointTitle(entry)}</title>
						</circle>
					),
				)}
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
		</div>
	);
}
