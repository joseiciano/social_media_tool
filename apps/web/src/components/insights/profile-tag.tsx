import type { Profile } from "@app/workspace";
import { DOT_CLASS } from "../media/profile-color";

export function ProfileTag(props: {
	profile: Pick<Profile, "name" | "color">;
}) {
	return (
		<span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-1.5 py-px text-[11px] text-slate-800 dark:bg-slate-800 dark:text-slate-200">
			<span
				aria-hidden="true"
				className={`inline-block h-1.5 w-1.5 rounded-full ${DOT_CLASS[props.profile.color]}`}
			/>
			{props.profile.name}
		</span>
	);
}
