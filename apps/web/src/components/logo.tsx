import { Link } from "@tanstack/react-router";

export function Logo() {
	return (
		<Link to="/channels" className="flex items-center gap-2 font-semibold">
			<span
				aria-hidden="true"
				className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-sm text-white"
			>
				S
			</span>
			<span>Scheduler</span>
		</Link>
	);
}
