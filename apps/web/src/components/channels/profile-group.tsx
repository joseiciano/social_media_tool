import type { Profile } from "@app/workspace";
import type { ChannelCardData } from "../../server/channels";
import { ChannelCard } from "./channel-card";

const DOT_CLASS: Record<Profile["color"], string> = {
	emerald: "bg-emerald-500",
	violet: "bg-violet-500",
	amber: "bg-amber-500",
	sky: "bg-sky-500",
	rose: "bg-rose-500",
};

/** One profile: color dot, name, its cards and a dashed "+ Connect to <profile>" card at the end. */
export function ProfileGroup(props: {
	profile: Profile;
	channels: ChannelCardData[];
	/** The channel with staged changes, if any. */
	stagedChannelId?: string;
	onConnect: () => void;
	onSelect: (channel: ChannelCardData) => void;
}) {
	const { profile, channels } = props;
	const headingId = `profile-${profile.id}`;
	return (
		<section aria-labelledby={headingId} className="mb-6">
			<div className="mb-2 flex items-center gap-2">
				<span
					aria-hidden="true"
					className={`inline-block h-2.5 w-2.5 rounded-full ${DOT_CLASS[profile.color]}`}
				/>
				<h2 id={headingId} className="text-sm font-semibold">
					{profile.name}
				</h2>
				<span className="text-xs text-slate-600 dark:text-slate-400">
					{channels.length} {channels.length === 1 ? "account" : "accounts"}
				</span>
			</div>
			<ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
				{channels.map((channel) => (
					<ChannelCard
						key={channel.id}
						channel={channel}
						staged={channel.id === props.stagedChannelId}
						onSelect={props.onSelect}
					/>
				))}
				<li>
					<button
						type="button"
						onClick={props.onConnect}
						className="flex h-full min-h-[7.5rem] w-full items-center justify-center rounded-lg border-2 border-dashed border-slate-300 px-3 text-sm text-slate-700 hover:border-indigo-500 hover:text-indigo-700 dark:border-slate-600 dark:text-slate-300 dark:hover:border-indigo-400 dark:hover:text-indigo-300"
					>
						+ Connect to {profile.name}
					</button>
				</li>
			</ul>
		</section>
	);
}
