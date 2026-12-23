import { providerDisplayName } from "@app/connections/result-codes";
import {
	formatCount,
	formatDecimal,
	hasWatchFigures,
	NO_NUMBER,
	NO_READINGS_TEXT,
	POST_HISTORY_TITLE,
	readingNote,
	sampleRowLabel,
} from "@app/insights/format";
import { useQuery } from "@tanstack/react-query";
import {
	getPostHistory,
	type PostHistory,
	type PostHistoryReading,
} from "../../server/insights";
import { PlatformBadge } from "../channels/platform-badge";
import { SidePanel } from "../channels/side-panel";
import { ClientDateTime, useMounted } from "../queue/client-time";
import { formatDateTime } from "../queue/queue-model";
import { HistoryFailed, HistoryLoading } from "./history-loading";

const HEAD = "px-3 py-2 font-medium";
const CELL = "px-3 py-2";
const NUMBER = "px-3 py-2 text-right tabular-nums";

function Figure(props: { text: string | null }) {
	if (props.text === null) {
		return (
			<>
				<span aria-hidden="true">{NO_NUMBER}</span>
				<span className="sr-only">No data</span>
			</>
		);
	}
	return <>{props.text}</>;
}

const count = (value: number | null) =>
	value === null ? null : formatCount(value);
const decimal = (value: number | null) =>
	value === null ? null : formatDecimal(value);

function ReadingRow(props: {
	reading: PostHistoryReading;
	history: PostHistory;
	columns: number;
	watch: boolean;
}) {
	const { reading, history } = props;
	const mounted = useMounted();
	const note = readingNote(
		reading,
		history.platform,
		providerDisplayName(history.platform),
		mounted ? formatDateTime(reading.dueAt) : "",
	);
	return (
		<tr>
			<th
				scope="row"
				className={`${CELL} sticky left-0 w-28 min-w-28 bg-white text-left font-normal dark:bg-slate-900`}
			>
				{sampleRowLabel(reading.sampleKey)}
			</th>
			{note !== null ? (
				<td
					colSpan={props.columns - 1}
					className="text-slate-700 italic dark:text-slate-300"
				>
					<div className={`${CELL} sticky left-28 w-56 sm:w-auto`}>{note}</div>
				</td>
			) : (
				<>
					<td className={`${CELL} whitespace-nowrap`}>
						{reading.capturedAt ? (
							<ClientDateTime iso={reading.capturedAt} />
						) : null}
					</td>
					<td className={NUMBER}>
						<Figure text={count(reading.views)} />
					</td>
					<td className={NUMBER}>
						<Figure text={count(reading.likes)} />
					</td>
					<td className={NUMBER}>
						<Figure text={count(reading.comments)} />
					</td>
					<td className={NUMBER}>
						<Figure text={count(reading.shares)} />
					</td>
					{props.watch ? (
						<>
							<td className={NUMBER}>
								<Figure text={decimal(reading.watchMinutes)} />
							</td>
							<td className={NUMBER}>
								<Figure text={decimal(reading.averageViewSeconds)} />
							</td>
							<td className={NUMBER}>
								<Figure text={decimal(reading.averageViewPercent)} />
							</td>
						</>
					) : null}
				</>
			)}
		</tr>
	);
}

function Body(props: { history: PostHistory }) {
	const { history } = props;
	const watch = hasWatchFigures(history.readings);
	const columns = watch ? 9 : 6;
	const platformName = providerDisplayName(history.platform);
	return (
		<>
			<p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
				<PlatformBadge platform={history.platform} size="sm" />
				<span>{platformName}</span>
				<span>{history.handle}</span>
				<span aria-hidden="true">·</span>
				<span>
					Published <ClientDateTime iso={history.publishedAt} />
				</span>
			</p>
			<p className="mt-2 text-sm break-words">{history.caption}</p>
			{history.readings.length === 0 ? (
				<p className="mt-4 text-sm text-slate-600 dark:text-slate-400">
					{NO_READINGS_TEXT}
				</p>
			) : (
				<section
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard user scrolls the table sideways
					tabIndex={0}
					aria-label="Readings, scrolls sideways"
					className="relative mt-4 overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600"
				>
					<table
						aria-label="Readings after publishing"
						className={`w-full text-sm ${watch ? "min-w-[48rem]" : "min-w-[30rem]"}`}
					>
						<thead className="text-left text-xs text-slate-600 dark:text-slate-400">
							<tr>
								<th scope="col" className={HEAD}>
									Reading
								</th>
								<th scope="col" className={HEAD}>
									Taken
								</th>
								<th scope="col" className={`${HEAD} text-right`}>
									Views
								</th>
								<th scope="col" className={`${HEAD} text-right`}>
									Likes
								</th>
								<th scope="col" className={`${HEAD} text-right`}>
									Comments
								</th>
								<th scope="col" className={`${HEAD} text-right`}>
									Shares
								</th>
								{watch ? (
									<>
										<th scope="col" className={`${HEAD} text-right`}>
											Watch minutes
										</th>
										<th scope="col" className={`${HEAD} text-right`}>
											Average view (seconds)
										</th>
										<th scope="col" className={`${HEAD} text-right`}>
											Average viewed (%)
										</th>
									</>
								) : null}
							</tr>
						</thead>
						<tbody className="divide-y divide-slate-200 dark:divide-slate-800">
							{history.readings.map((reading) => (
								<ReadingRow
									key={reading.sampleKey}
									reading={reading}
									history={history}
									columns={columns}
									watch={watch}
								/>
							))}
						</tbody>
					</table>
				</section>
			)}
		</>
	);
}

function Content(props: { postId: string }) {
	const { data, isError } = useQuery({
		queryKey: ["insights-post-history", props.postId],
		queryFn: () => getPostHistory({ data: { postId: props.postId } }),
		staleTime: 0,
		retry: false,
	});
	if (isError) return <HistoryFailed />;
	if (!data) return <HistoryLoading />;
	return <Body history={data} />;
}

/** The readings of one post: each reading with its time and numbers, or the reason it is missing. */
export function PostHistoryDialog(props: {
	postId: string | null;
	onClose: () => void;
}) {
	return (
		<SidePanel
			open={props.postId !== null}
			title={POST_HISTORY_TITLE}
			onClose={props.onClose}
			placement="center"
			wide
			fullOnPhone
		>
			{props.postId ? <Content postId={props.postId} /> : null}
		</SidePanel>
	);
}
