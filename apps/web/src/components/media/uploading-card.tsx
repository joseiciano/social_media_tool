import type { Profile } from "@app/workspace";
import { Icon } from "../icon";
import { DOT_CLASS, GRADIENT_CLASS } from "./profile-color";

export type UploadingVideo = {
	key: string;
	profileId: string;
	name: string;
	/** Fraction of bytes sent, 0 to 1. */
	progress: number;
};

/** A running upload: file name, progress bar, "Uploading N%" and Cancel. */
export function UploadingCard(props: {
	upload: UploadingVideo;
	profile: Profile | undefined;
	showProfile: boolean;
	onCancel: () => void;
}) {
	const { upload, profile } = props;
	const percent = Math.floor(upload.progress * 100);
	return (
		<li className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
			<div
				className={`grid aspect-video place-items-center bg-gradient-to-br text-white/90 ${profile ? GRADIENT_CLASS[profile.color] : "from-slate-700 to-slate-900"}`}
			>
				<Icon name="play" className="h-8 w-8" />
			</div>
			<div className="p-3">
				<div className="flex items-center gap-2">
					<h2 className="min-w-0 flex-1 truncate text-sm font-medium">
						{upload.name}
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
				<div
					role="progressbar"
					aria-label="Upload progress"
					aria-valuenow={percent}
					aria-valuemin={0}
					aria-valuemax={100}
					className="mt-2 h-1.5 rounded bg-slate-200 dark:bg-slate-700"
				>
					<div
						className="h-1.5 rounded bg-indigo-600 dark:bg-indigo-400"
						style={{ width: `${percent}%` }}
					/>
				</div>
				<div className="mt-1 flex items-center justify-between gap-2">
					<p className="text-xs text-slate-600 dark:text-slate-400">
						Uploading {percent}%
					</p>
					<button
						type="button"
						onClick={props.onCancel}
						className="rounded-md px-2 py-1 text-xs font-medium text-slate-800 underline underline-offset-2 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800"
					>
						Cancel
						<span className="sr-only"> upload of {upload.name}</span>
					</button>
				</div>
			</div>
		</li>
	);
}
