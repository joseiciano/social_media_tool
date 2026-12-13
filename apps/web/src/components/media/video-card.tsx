import type { Profile } from "@app/workspace";
import type { ReadyVideo } from "../../server/media";
import { Icon } from "../icon";
import { formatDuration, formatResolution, formatSize } from "./format";
import { PlatformChips } from "./platform-chips";
import { DOT_CLASS, GRADIENT_CLASS } from "./profile-color";

/** A ready video: gradient preview with a play icon and the duration, name, details and, in the all-profiles view, the profile tag. */
export function VideoCard(props: {
	video: ReadyVideo;
	profile: Profile | undefined;
	showProfile: boolean;
}) {
	const { video, profile } = props;
	const duration = formatDuration(video.durationSeconds);
	return (
		<li className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
			<div
				className={`relative grid aspect-video place-items-center bg-gradient-to-br text-white/90 ${profile ? GRADIENT_CLASS[profile.color] : "from-slate-700 to-slate-900"}`}
			>
				<Icon name="play" className="h-8 w-8" />
				<span className="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white tabular-nums">
					<span className="sr-only">Length </span>
					{duration}
				</span>
			</div>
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
			</div>
		</li>
	);
}
