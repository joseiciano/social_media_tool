import { formatCount, NO_NUMBER } from "@app/insights/format";
import type { Profile } from "@app/workspace";
import { useLinkProps } from "@tanstack/react-router";
import { profileSearch } from "../../lib/search-schema";
import type { InsightsProfile } from "../../server/insights";
import { DOT_CLASS } from "../media/profile-color";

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

function ProfileLink(props: {
	profile: Pick<Profile, "id" | "name" | "color">;
}) {
	const linkProps = useLinkProps({
		to: ".",
		search: (prev) => ({ ...prev, ...profileSearch(props.profile.id) }),
	});
	return (
		<a
			{...linkProps}
			className="flex items-center gap-2 whitespace-nowrap underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
		>
			<span
				aria-hidden="true"
				className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DOT_CLASS[props.profile.color]}`}
			/>
			{props.profile.name}
		</a>
	);
}

/**
 * The By profile table for all profiles. A profile name opens that profile and keeps the range.
 * Each row sums the By channel rows of its profile.
 */
export function ProfileTable(props: {
	rows: InsightsProfile[];
	profiles: Pick<Profile, "id" | "name" | "color">[];
}) {
	return (
		<div className="mt-4 rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
			<h2 id="insights-by-profile" className="px-4 pt-4 text-sm font-semibold">
				By profile
			</h2>
			<section
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard user scrolls the table sideways
				tabIndex={0}
				aria-labelledby="insights-by-profile"
				className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600"
			>
				<table
					aria-labelledby="insights-by-profile"
					className="mt-2 w-full min-w-[28rem] text-sm"
				>
					<thead className="text-left text-xs text-slate-600 dark:text-slate-400">
						<tr>
							<th scope="col" className={HEAD}>
								Profile
							</th>
							<th scope="col" className={`${HEAD} text-right`}>
								Channels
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
						{props.rows.map((row) => {
							const profile = props.profiles.find(
								(p) => p.id === row.profileId,
							);
							if (!profile) return null;
							return (
								<tr key={row.profileId}>
									<th
										scope="row"
										className={`${CELL} sticky left-0 bg-white text-left font-normal dark:bg-slate-900`}
									>
										<ProfileLink profile={profile} />
									</th>
									<td className={NUMBER}>{formatCount(row.channels)}</td>
									<td className={NUMBER}>
										<Count value={row.views} />
									</td>
									<td className={NUMBER}>
										<Count value={row.likes} />
									</td>
									<td className={NUMBER}>
										<Count value={row.comments} />
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</section>
		</div>
	);
}
