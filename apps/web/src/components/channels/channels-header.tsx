import type { Ref } from "react";
import type { BufferUsage } from "../../server/channels";
import { Icon } from "../icon";

const PRIMARY =
	"inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700";
const SECONDARY =
	"inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800";

/** Title, "Buffer: N of M channels used" (once Buffer exists), "New profile" and "Connect account". */
export function ChannelsHeader(props: {
	buffer: BufferUsage | null;
	newProfileOpen: boolean;
	newProfileRef: Ref<HTMLButtonElement>;
	headingRef?: Ref<HTMLHeadingElement>;
	onNewProfile: () => void;
	onConnect: () => void;
}) {
	return (
		<div className="mb-6 flex flex-wrap items-start justify-between gap-3">
			<div>
				<h1
					ref={props.headingRef}
					tabIndex={-1}
					className="text-2xl font-semibold outline-none"
				>
					Channels
				</h1>
				<p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
					Group accounts into profiles.
				</p>
			</div>
			<div className="flex flex-wrap items-center gap-3">
				{props.buffer ? (
					<p className="text-sm text-slate-600 dark:text-slate-400">
						Buffer:{" "}
						<strong className="text-slate-900 dark:text-slate-100">
							{props.buffer.used} of {props.buffer.limit}
						</strong>{" "}
						channels used
					</p>
				) : null}
				<button
					ref={props.newProfileRef}
					type="button"
					aria-expanded={props.newProfileOpen}
					onClick={props.onNewProfile}
					className={SECONDARY}
				>
					<Icon name="plus" className="h-4 w-4" />
					New profile
				</button>
				<button type="button" onClick={props.onConnect} className={PRIMARY}>
					<Icon name="plus" className="h-4 w-4" />
					Connect account
				</button>
			</div>
		</div>
	);
}
