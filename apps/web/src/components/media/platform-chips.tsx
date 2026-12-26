import type { PlatformCheck } from "@app/media";
import { Icon } from "../icon";

const OK_CLASS =
	"bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200";
const FAIL_CLASS = "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200";

/** One chip per platform, green with a check when the video fits and red with a cross when not, then one red line per broken rule. */
export function PlatformChips(props: { checks: PlatformCheck[] }) {
	if (props.checks.length === 0) return null;
	const broken = props.checks.flatMap((check) => check.problems);
	return (
		<>
			<ul aria-label="Platform checks" className="mt-3 flex flex-wrap gap-1.5">
				{props.checks.map((check) => (
					<li
						key={check.platform}
						title={
							check.ok
								? `Fits ${check.name}`
								: check.problems.map((problem) => problem.message).join(". ")
						}
						className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${check.ok ? OK_CLASS : FAIL_CLASS}`}
					>
						<Icon name={check.ok ? "check" : "close"} className="h-3 w-3" />
						{check.name}
						<span className="sr-only">
							{check.ok ? ": fits" : ": does not fit"}
						</span>
					</li>
				))}
			</ul>
			{broken.map((problem) => (
				<p
					key={problem.message}
					className="mt-1.5 text-xs text-red-700 dark:text-red-300"
				>
					{problem.message}
				</p>
			))}
		</>
	);
}
