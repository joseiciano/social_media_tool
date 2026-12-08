import type { PlatformId } from "@app/connections";

const BADGES: Record<PlatformId, { short: string; color: string }> = {
	linkedin: { short: "in", color: "bg-sky-700" },
	x: { short: "X", color: "bg-neutral-900 dark:bg-neutral-700" },
	tiktok: { short: "TT", color: "bg-pink-700" },
	bluesky: { short: "bs", color: "bg-blue-700" },
	youtube: { short: "YT", color: "bg-red-700" },
	fake: { short: "F", color: "bg-slate-700" },
};

/** The platform's colored letter badge. Decorative: the platform name always sits next to it. */
export function PlatformBadge(props: {
	platform: PlatformId;
	size?: "sm" | "md";
}) {
	const badge = BADGES[props.platform];
	const size = props.size === "sm" ? "h-5 w-5 text-[9px]" : "h-9 w-9 text-xs";
	return (
		<span
			aria-hidden="true"
			className={`inline-grid shrink-0 place-items-center rounded-md font-semibold text-white ${size} ${badge.color}`}
		>
			{badge.short}
		</span>
	);
}
