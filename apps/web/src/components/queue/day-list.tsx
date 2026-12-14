import type { QueuePost } from "../../server/posts";
import { useMounted } from "./client-time";
import { PostRow } from "./post-row";
import { formatDayHeading, groupByDay } from "./queue-model";

const LIST =
	"mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900";

/**
 * The posts grouped by day in the browser's time zone. Before the page mounts the zone is not known,
 * so the server HTML is one list in time order; the day headings appear right after mount.
 */
export function DayList(props: { posts: QueuePost[]; showProfile: boolean }) {
	const mounted = useMounted();
	if (!mounted) {
		return (
			<ul className={LIST}>
				{props.posts.map((post) => (
					<PostRow key={post.id} post={post} showProfile={props.showProfile} />
				))}
			</ul>
		);
	}
	const now = new Date();
	return (
		<>
			{groupByDay(props.posts).map((group) => (
				<section key={group.key} className="mb-6">
					<h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
						{formatDayHeading(group.key, now)}
					</h2>
					<ul className={LIST}>
						{group.posts.map((post) => (
							<PostRow
								key={post.id}
								post={post}
								showProfile={props.showProfile}
							/>
						))}
					</ul>
				</section>
			))}
		</>
	);
}
