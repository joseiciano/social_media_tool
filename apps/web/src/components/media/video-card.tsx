import type { Profile } from "@app/workspace";
import { useId } from "react";
import type { ReadyVideo } from "../../server/media";
import { formatDuration, formatResolution, formatSize } from "./format";
import { LinkNote } from "./link-note";
import { PlatformChips } from "./platform-chips";
import { DOT_CLASS, GRADIENT_CLASS } from "./profile-color";
import { VideoPreview } from "./video-preview";

/** A ready video: preview with a play button and the duration, name, details and, in the all-profiles view, the profile tag. */
export function VideoCard(props: {
	video: ReadyVideo;
	profile: Profile | undefined;
	showProfile: boolean;
	onDelete: (video: ReadyVideo) => void;
}) {
	const { video, profile } = props;
	const usageId = useId();
	const used = video.usedBy !== null && video.usedBy > 0;
	const duration = formatDuration(video.durationSeconds);
	return (
		<li className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
			<VideoPreview
				videoId={video.id}
				name={video.name}
				duration={duration}
				gradientClass={
					profile
						? GRADIENT_CLASS[profile.color]
						: "from-slate-700 to-slate-900"
				}
			/>
			<div className="p-3">
				<div className="flex items-center gap-2">
					<h2 className="min-w-0 flex-1 truncate text-sm font-medium">
						{video.name}
					</h2>
					{props.showProfile && profile ? (
						<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-800 dark:bg-slate-800 dark:text-slate-200">
							<span
								aria-hidden="true"
								className={`inline-block h-2 w-2 rounded-full ${DOT_CLASS[profile.color]}`}
							/>
							{profile.name}
						</span>
					) : null}
				</div>
				<p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
					{duration} · {formatResolution(video.width, video.height)} ·{" "}
					{formatSize(video.sizeBytes)}
				</p>
				<PlatformChips checks={video.checks} />
				{video.link ? (
					<LinkNote label={video.link.label} expiresAt={video.link.expiresAt} />
				) : null}
				{used ? (
					<p
						id={usageId}
						data-testid="video-usage"
						className="mt-2 text-xs text-slate-700 dark:text-slate-300"
					>
						{usedByText(video.usedBy ?? 0)}
					</p>
				) : null}
				<button
					type="button"
					disabled={used}
					aria-describedby={used ? usageId : undefined}
					aria-label={`Delete ${video.name}`}
					onClick={() => props.onDelete(video)}
					className="mt-3 rounded-md border border-red-600 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-600 disabled:hover:bg-white dark:border-red-400 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950 dark:disabled:border-slate-600 dark:disabled:text-slate-400 dark:disabled:hover:bg-slate-900"
				>
					Delete
				</button>
			</div>
		</li>
	);
}

function usedByText(count: number): string {
	return count === 1
		? "Used by 1 scheduled post"
		: `Used by ${count} scheduled posts`;
}
