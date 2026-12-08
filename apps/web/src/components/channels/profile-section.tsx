import type { Profile } from "@app/workspace";
import { useId, useState } from "react";

const DOT_CLASS: Record<Profile["color"], string> = {
	emerald: "bg-emerald-500",
	violet: "bg-violet-500",
	amber: "bg-amber-500",
	sky: "bg-sky-500",
	rose: "bg-rose-500",
};

function Dot(props: { profile: Profile }) {
	return (
		<span
			aria-hidden="true"
			className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DOT_CLASS[props.profile.color]}`}
		/>
	);
}

/**
 * The channel's profile with its color dot, and a "Move to another profile" link that opens a radio
 * list of the workspace's profiles. Choosing one stages the move; choosing the current one clears it.
 */
export function ProfileSection(props: {
	profiles: Profile[];
	currentProfileId: string;
	stagedProfileId: string | undefined;
	channelCount: (profileId: string) => number;
	onStage: (profileId: string | undefined) => void;
}) {
	const labelId = useId();
	const listId = useId();
	const [open, setOpen] = useState(false);
	const current = props.profiles.find((p) => p.id === props.currentProfileId);
	const target = props.profiles.find((p) => p.id === props.stagedProfileId);
	const chosen = props.stagedProfileId ?? props.currentProfileId;
	if (!current) return null;
	return (
		<div className="mt-5">
			<p id={labelId} className="text-sm font-medium">
				Profile
			</p>
			<div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
				<span className="flex items-center gap-2 text-sm">
					<Dot profile={current} />
					{current.name}
					{target ? (
						<>
							<span aria-hidden="true">→</span>
							<Dot profile={target} />
							<strong>{target.name}</strong>
						</>
					) : null}
				</span>
				<button
					type="button"
					aria-expanded={open}
					aria-controls={listId}
					onClick={() => setOpen((value) => !value)}
					className="rounded-md text-sm font-medium text-indigo-700 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:text-indigo-300"
				>
					{open ? "Close" : "Move to another profile"}
				</button>
			</div>
			{open ? (
				<fieldset id={listId} className="mt-2" aria-labelledby={labelId}>
					<legend className="sr-only">Move to profile</legend>
					<ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
						{props.profiles.map((profile) => (
							<li key={profile.id}>
								<label
									className={`flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-800 ${chosen === profile.id ? "bg-indigo-50 dark:bg-indigo-950" : ""}`}
								>
									<input
										type="radio"
										name="move-profile"
										value={profile.id}
										checked={chosen === profile.id}
										onChange={() =>
											props.onStage(
												profile.id === props.currentProfileId
													? undefined
													: profile.id,
											)
										}
										className="h-4 w-4 accent-indigo-600"
									/>
									<Dot profile={profile} />
									<span className="flex-1">{profile.name}</span>
									<span className="text-xs text-slate-600 dark:text-slate-400">
										{profile.id === props.currentProfileId
											? "Current"
											: accountsLabel(props.channelCount(profile.id))}
									</span>
								</label>
							</li>
						))}
					</ul>
				</fieldset>
			) : null}
		</div>
	);
}

function accountsLabel(count: number): string {
	return count === 1 ? "1 account" : `${count} accounts`;
}
