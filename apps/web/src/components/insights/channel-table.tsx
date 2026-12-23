import { providerDisplayName } from "@app/connections/result-codes";
import {
	BUFFER_METRICS_TEXT,
	FIRST_SYNC_TEXT,
	followersChangeText,
	formatCount,
	NO_NUMBER,
	PAUSED_TEXT,
	type RangeDays,
	syncAgeText,
	unavailableText,
} from "@app/insights/format";
import type { Profile } from "@app/workspace";
import { useState } from "react";
import type { InsightsChannel } from "../../server/insights";
import { PlatformBadge } from "../channels/platform-badge";
import { AccountHistoryDialog } from "./account-history-dialog";
import { ProfileTag } from "./profile-tag";

const HEAD = "px-4 py-2 font-medium";
const CELL = "px-4 py-2";
const NUMBER = "px-4 py-2 text-right tabular-nums";

function Count(props: { value: number | null }) {
	if (props.value === null) {
		return (
			<>
				<span aria-hidden="true">{NO_NUMBER}</span>
				<span className="sr-only">No data</span>
			</>
		);
	}
	return <>{formatCount(props.value)}</>;
}

function ChannelName(props: { row: InsightsChannel }) {
	return (
		<span className="flex items-center gap-2 whitespace-nowrap">
			<PlatformBadge platform={props.row.platform} size="sm" />
			{providerDisplayName(props.row.platform)}
			<span className="text-slate-600 dark:text-slate-400">
				{props.row.handle}
			</span>
		</span>
	);
}

function sentenceOf(row: InsightsChannel): string {
	if (row.kind === "buffer") return BUFFER_METRICS_TEXT;
	if (row.kind === "unavailable") {
		return unavailableText(providerDisplayName(row.platform));
	}
	return FIRST_SYNC_TEXT;
}

/**
 * The By channel table. A Buffer account, a platform with no metrics and a new account get one
 * sentence across the number columns. A paused account keeps its last numbers.
 */
export function ChannelTable(props: {
	rows: InsightsChannel[];
	profiles: Pick<Profile, "id" | "name" | "color">[];
	showProfile: boolean;
	rangeDays: RangeDays;
	generatedAt: string;
}) {
	const nowMs = Date.parse(props.generatedAt);
	const [historyChannelId, setHistoryChannelId] = useState<string | null>(null);
	return (
		<div className="mt-4 rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
			<h2 id="insights-by-channel" className="px-4 pt-4 text-sm font-semibold">
				By channel
			</h2>
			<section
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard user scrolls the table sideways
				tabIndex={0}
				aria-labelledby="insights-by-channel"
				className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600"
			>
				<table
					aria-labelledby="insights-by-channel"
					className="mt-2 w-full min-w-[40rem] text-sm"
				>
					<thead className="text-left text-xs text-slate-600 dark:text-slate-400">
						<tr>
							<th scope="col" className={HEAD}>
								Channel
							</th>
							{props.showProfile ? (
								<th scope="col" className={HEAD}>
									Profile
								</th>
							) : null}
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
								Followers
							</th>
							<th scope="col" className={HEAD}>
								Last sync
							</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-slate-200 dark:divide-slate-800">
						{props.rows.length === 0 ? (
							<tr>
								<td
									colSpan={props.showProfile ? 7 : 6}
									className={`${CELL} text-slate-600 dark:text-slate-400`}
								>
									No channels in this profile.
								</td>
							</tr>
						) : null}
						{props.rows.map((row) => {
							const profile = props.profiles.find(
								(p) => p.id === row.profileId,
							);
							return (
								<tr key={row.channelId}>
									<th
										scope="row"
										className={`${CELL} sticky left-0 bg-white text-left font-normal dark:bg-slate-900`}
									>
										{row.kind === "numbers" ? (
											<button
												type="button"
												aria-haspopup="dialog"
												onClick={() => setHistoryChannelId(row.channelId)}
												className="rounded hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
											>
												<ChannelName row={row} />
												<span className="sr-only">, show followers by day</span>
											</button>
										) : (
											<ChannelName row={row} />
										)}
									</th>
									{props.showProfile ? (
										<td className={CELL}>
											{profile ? <ProfileTag profile={profile} /> : null}
										</td>
									) : null}
									{row.kind === "numbers" ? (
										<>
											<td className={NUMBER}>
												<Count value={row.views} />
											</td>
											<td className={NUMBER}>
												<Count value={row.likes} />
											</td>
											<td className={NUMBER}>
												<Count value={row.comments} />
											</td>
											<td className={NUMBER}>
												<Count value={row.followers} />
												{row.followers === null ? null : (
													<span className="block text-xs text-slate-600 dark:text-slate-400">
														{followersChangeText(
															row.followersChange,
															props.rangeDays,
														)}
													</span>
												)}
											</td>
											<td
												className={`${CELL} whitespace-nowrap ${row.paused ? "text-amber-800 dark:text-amber-300" : "text-slate-600 dark:text-slate-400"}`}
											>
												{row.paused
													? PAUSED_TEXT
													: row.lastSyncAt
														? syncAgeText(Date.parse(row.lastSyncAt), nowMs)
														: NO_NUMBER}
											</td>
										</>
									) : (
										<td
											colSpan={5}
											className={`${CELL} text-slate-600 dark:text-slate-400 ${row.kind === "buffer" ? "italic" : ""}`}
										>
											{sentenceOf(row)}
										</td>
									)}
								</tr>
							);
						})}
					</tbody>
				</table>
			</section>
			<AccountHistoryDialog
				channelId={historyChannelId}
				onClose={() => setHistoryChannelId(null)}
			/>
		</div>
	);
}
