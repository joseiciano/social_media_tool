import {
	changeText,
	formatCount,
	NO_NUMBER,
	type RangeDays,
	TILE_LABELS,
} from "@app/insights/format";
import type { InsightsTile } from "../../server/insights";

/** The four tiles as a definition list: the number, then how it changed against the previous period. */
export function Tiles(props: { tiles: InsightsTile[]; rangeDays: RangeDays }) {
	return (
		<dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
			{props.tiles.map((tile) => (
				<div
					key={tile.key}
					className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
				>
					<dt className="text-xs text-slate-600 dark:text-slate-400">
						{TILE_LABELS[tile.key]}
					</dt>
					<dd className="mt-1 text-2xl font-semibold tabular-nums">
						{tile.value === null ? (
							<>
								<span aria-hidden="true">{NO_NUMBER}</span>
								<span className="sr-only">No data</span>
							</>
						) : (
							formatCount(tile.value)
						)}
					</dd>
					<dd className="text-xs text-slate-600 dark:text-slate-400">
						{changeText(tile.value, tile.previous, props.rangeDays)}
					</dd>
				</div>
			))}
		</dl>
	);
}
