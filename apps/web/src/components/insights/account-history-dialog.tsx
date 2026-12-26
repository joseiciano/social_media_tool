import { providerDisplayName } from "@app/connections/result-codes";
import {
	ACCOUNT_HISTORY_TITLE,
	dayLabelWithYear,
	formatCount,
	NO_FOLLOWER_DAYS_TEXT,
	NO_NUMBER,
} from "@app/insights/format";
import { useQuery } from "@tanstack/react-query";
import { type ChannelHistory, getChannelHistory } from "../../server/insights";
import { PlatformBadge } from "../channels/platform-badge";
import { SidePanel } from "../channels/side-panel";
import { HistoryFailed, HistoryLoading } from "./history-loading";
import { LineChart } from "./line-chart";

function Body(props: { history: ChannelHistory }) {
	const { history } = props;
	const oldestFirst = [...history.days].reverse();
	const hasNumbers = history.days.some((d) => d.followers !== null);
	return (
		<>
			<p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
				<PlatformBadge platform={history.platform} size="sm" />
				<span>{providerDisplayName(history.platform)}</span>
				<span>{history.handle}</span>
			</p>
			{history.days.length === 0 || !hasNumbers ? (
				<p className="mt-4 text-sm text-slate-600 dark:text-slate-400">
					{NO_FOLLOWER_DAYS_TEXT}
				</p>
			) : (
				<div className="mt-4">
					<LineChart days={oldestFirst} />
				</div>
			)}
			{history.days.length > 0 ? (
				<table aria-label="Followers by day" className="mt-4 w-full text-sm">
					<thead className="text-left text-xs text-slate-600 dark:text-slate-400">
						<tr>
							<th scope="col" className="px-3 py-2 font-medium">
								Day
							</th>
							<th scope="col" className="px-3 py-2 text-right font-medium">
								Followers
							</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-slate-200 dark:divide-slate-800">
						{history.days.map((entry) => (
							<tr key={entry.day}>
								<th scope="row" className="px-3 py-2 text-left font-normal">
									{dayLabelWithYear(entry.day)}
								</th>
								<td className="px-3 py-2 text-right tabular-nums">
									{entry.followers === null ? (
										<>
											<span aria-hidden="true">{NO_NUMBER}</span>
											<span className="sr-only">No data</span>
										</>
									) : (
										formatCount(entry.followers)
									)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : null}
		</>
	);
}

function Content(props: { channelId: string }) {
	const { data, isError } = useQuery({
		queryKey: ["insights-channel-history", props.channelId],
		queryFn: () => getChannelHistory({ data: { channelId: props.channelId } }),
		staleTime: 0,
		retry: false,
	});
	if (isError) return <HistoryFailed />;
	if (!data) return <HistoryLoading />;
	return <Body history={data} />;
}

/** The followers by day of one account: a line and a table of the last 90 days. */
export function AccountHistoryDialog(props: {
	channelId: string | null;
	onClose: () => void;
}) {
	return (
		<SidePanel
			open={props.channelId !== null}
			title={ACCOUNT_HISTORY_TITLE}
			onClose={props.onClose}
			placement="center"
			fullOnPhone
		>
			{props.channelId ? <Content channelId={props.channelId} /> : null}
		</SidePanel>
	);
}
