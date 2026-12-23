import { providerDisplayName } from "@app/connections/result-codes";
import {
	BUFFER_METRICS_TEXT,
	BY_POST_TITLE,
	dayLabelWithYear,
	emptyRangeText,
	FIRST_READING_TEXT,
	formatCount,
	NO_NUMBER,
	openOnText,
	POSTS_PAGE_SIZE,
	SHOW_MORE_TEXT,
} from "@app/insights/format";
import type { Profile } from "@app/workspace";
import { useState } from "react";
import type { InsightsChannel, InsightsPost } from "../../server/insights";
import { PlatformBadge } from "../channels/platform-badge";
import { PostHistoryDialog } from "./post-history-dialog";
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

/**
 * The By post table, newest first, 50 rows and then "Show more". A Buffer post and a post with no
 * reading yet get one sentence across the three number columns. Captions are React text only.
 */
export function PostTable(props: {
	posts: InsightsPost[];
	channels: InsightsChannel[];
	profiles: Pick<Profile, "id" | "name" | "color">[];
	showProfile: boolean;
	profileLabel: string;
}) {
	const [shown, setShown] = useState(POSTS_PAGE_SIZE);
	const [historyPostId, setHistoryPostId] = useState<string | null>(null);
	const rows = props.posts.slice(0, shown);
	return (
		<div className="mt-4 rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
			<h2 id="insights-by-post" className="px-4 pt-4 text-sm font-semibold">
				{BY_POST_TITLE}
			</h2>
			<section
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard user scrolls the table sideways
				tabIndex={0}
				aria-labelledby="insights-by-post"
				className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600"
			>
				<table
					aria-labelledby="insights-by-post"
					className="mt-2 w-full min-w-[36rem] text-sm"
				>
					<thead className="text-left text-xs text-slate-600 dark:text-slate-400">
						<tr>
							<th scope="col" className={HEAD}>
								Post
							</th>
							<th scope="col" className={HEAD}>
								Published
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
						</tr>
					</thead>
					<tbody className="divide-y divide-slate-200 dark:divide-slate-800">
						{rows.length === 0 ? (
							<tr>
								<td
									colSpan={5}
									className={`${CELL} text-slate-600 dark:text-slate-400`}
								>
									{emptyRangeText(props.profileLabel)}
								</td>
							</tr>
						) : null}
						{rows.map((post) => {
							const channel = props.channels.find(
								(c) => c.channelId === post.channelId,
							);
							const profile = props.profiles.find(
								(p) => p.id === channel?.profileId,
							);
							const platformName = channel
								? providerDisplayName(channel.platform)
								: "the platform";
							const sentence =
								post.publishedVia === "buffer"
									? BUFFER_METRICS_TEXT
									: post.hasReading
										? null
										: FIRST_READING_TEXT;
							return (
								<tr key={post.postId}>
									<th scope="row" className={`${CELL} text-left font-normal`}>
										<span className="flex min-w-[16rem] items-center gap-2">
											{channel ? (
												<PlatformBadge platform={channel.platform} size="sm" />
											) : null}
											<span className="sr-only">{platformName}:</span>
											{post.publishedVia === "api" ? (
												<button
													type="button"
													aria-haspopup="dialog"
													onClick={() => setHistoryPostId(post.postId)}
													className="min-w-0 rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
												>
													<span
														className="block max-w-[20rem] truncate"
														title={post.caption}
													>
														{post.caption}
													</span>
													<span className="sr-only">, show readings</span>
												</button>
											) : (
												<span
													className="max-w-[20rem] truncate"
													title={post.caption}
												>
													{post.caption}
												</span>
											)}
											{props.showProfile && profile ? (
												<ProfileTag profile={profile} />
											) : null}
											{post.externalUrl ? (
												<a
													href={post.externalUrl}
													target="_blank"
													rel="noopener noreferrer"
													className="shrink-0 rounded text-xs text-indigo-700 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:text-indigo-300"
												>
													{openOnText(platformName)}
												</a>
											) : null}
										</span>
									</th>
									<td
										className={`${CELL} whitespace-nowrap text-slate-600 dark:text-slate-400`}
									>
										{dayLabelWithYear(post.publishDay)}
									</td>
									{sentence ? (
										<td
											colSpan={3}
											className={`${CELL} italic text-slate-600 dark:text-slate-400`}
										>
											{sentence}
										</td>
									) : (
										<>
											<td className={NUMBER}>
												<Count value={post.views} />
											</td>
											<td className={NUMBER}>
												<Count value={post.likes} />
											</td>
											<td className={NUMBER}>
												<Count value={post.comments} />
											</td>
										</>
									)}
								</tr>
							);
						})}
					</tbody>
				</table>
			</section>
			<PostHistoryDialog
				postId={historyPostId}
				onClose={() => setHistoryPostId(null)}
			/>
			{shown < props.posts.length ? (
				<div className="px-4 pb-4 pt-2">
					<button
						type="button"
						onClick={() => setShown((n) => n + POSTS_PAGE_SIZE)}
						className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-700"
					>
						{SHOW_MORE_TEXT}
					</button>
				</div>
			) : null}
		</div>
	);
}
