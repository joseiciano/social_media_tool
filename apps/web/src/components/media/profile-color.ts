import type { Profile } from "@app/workspace";

export const DOT_CLASS: Record<Profile["color"], string> = {
	emerald: "bg-emerald-500",
	violet: "bg-violet-500",
	amber: "bg-amber-500",
	sky: "bg-sky-500",
	rose: "bg-rose-500",
};

/** The preview gradient of a video card, by the color of its profile. */
export const GRADIENT_CLASS: Record<Profile["color"], string> = {
	emerald: "from-emerald-700 to-teal-900",
	violet: "from-violet-700 to-indigo-900",
	amber: "from-amber-700 to-orange-900",
	sky: "from-sky-700 to-blue-900",
	rose: "from-rose-700 to-pink-900",
};
