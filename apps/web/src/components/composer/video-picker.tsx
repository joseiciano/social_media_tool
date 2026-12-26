import type { Profile } from "@app/workspace";
import { Link } from "@tanstack/react-router";
import type { ComposerVideo } from "../../server/posts";
import { formatDuration } from "../media/format";
import { GRADIENT_CLASS } from "../media/profile-color";
import { VideoPreview } from "../media/video-preview";

/** The ready videos of the profile as a radio grid, and a player for the chosen one. */
export function VideoPicker(props: {
	videos: ComposerVideo[];
	value: string | null;
	color: Profile["color"];
	onChange: (videoId: string) => void;
}) {
	const chosen = props.videos.find((video) => video.id === props.value);
	return (
		<fieldset className="m-0 min-w-0 border-0 p-0">
			<legend className="text-sm font-medium">Video</legend>
			{props.videos.length === 0 ? (
				<p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
					No videos in this profile. Upload one on the{" "}
					<Link
						to="/media"
						search={(prev) => ({ ...prev, compose: undefined })}
						className="font-medium text-indigo-700 underline hover:no-underline dark:text-indigo-300"
					>
						Media page
					</Link>
					.
				</p>
			) : (
				<div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
					{props.videos.map((video) => (
						<label key={video.id} className="relative cursor-pointer">
							<input
								type="radio"
								name="video"
								value={video.id}
								checked={props.value === video.id}
								onChange={() => props.onChange(video.id)}
								className="peer sr-only"
							/>
							<span
								className={`grid aspect-[3/4] place-items-end rounded-md bg-gradient-to-br p-1 ring-offset-2 peer-checked:ring-2 peer-checked:ring-indigo-600 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-600 dark:ring-offset-slate-900 ${GRADIENT_CLASS[props.color]}`}
							>
								<span className="rounded bg-black/70 px-1 text-[10px] text-white tabular-nums">
									<span className="sr-only">Length </span>
									{formatDuration(video.durationSeconds)}
								</span>
							</span>
							<span className="mt-1 block truncate text-[11px] text-slate-700 dark:text-slate-300">
								{video.name}
							</span>
						</label>
					))}
				</div>
			)}
			{chosen ? (
				<div className="mt-3 overflow-hidden rounded-lg">
					<VideoPreview
						key={chosen.id}
						videoId={chosen.id}
						name={chosen.name}
						duration={formatDuration(chosen.durationSeconds)}
						gradientClass={`bg-gradient-to-br ${GRADIENT_CLASS[props.color]}`}
					/>
				</div>
			) : null}
		</fieldset>
	);
}
