import { useId } from "react";
import type { BufferUsage } from "../../server/channels";
import { methodLabel } from "./staged-changes";

export type BufferMatchOption = {
	vendorChannelId: string;
	handle: string;
	displayName: string;
};

/** What the panel knows about the Buffer channels that match this account. */
export type BufferMatchState =
	| { kind: "idle" }
	| { kind: "loading" }
	| { kind: "none" }
	| { kind: "error" }
	| { kind: "found"; options: BufferMatchOption[] };

/**
 * "Publish with": two radio option cards, the platform API and Buffer, the current one labeled
 * "Current". Choosing Buffer for an API account lists the Buffer channels of the same account;
 * choosing the API for a Buffer account is staged and finishes through the platform sign-in on Save.
 * A platform that cannot switch has the other card disabled with the way to change it.
 */
export function PublishWithSection(props: {
	platformName: string;
	handle: string;
	current: "api" | "buffer";
	/** The method chosen in the panel: the staged one, or the current one. */
	chosen: "api" | "buffer";
	switchable: boolean;
	buffer: BufferUsage | null;
	match: BufferMatchState;
	chosenBufferChannelId: string | undefined;
	onChoose: (method: "api" | "buffer") => void;
	onChooseBufferChannel: (vendorChannelId: string) => void;
}) {
	const legendId = useId();
	const noteId = useId();
	const full =
		props.current !== "buffer" &&
		props.buffer !== null &&
		props.buffer.used >= props.buffer.limit;
	const other = props.current === "api" ? "buffer" : "api";
	const disabledReason = !props.switchable
		? "To change how this account posts, disconnect it and connect it again."
		: other === "buffer" && full && props.buffer
			? `Buffer is not available: all ${props.buffer.limit} Buffer channels are in use.`
			: null;
	const bufferLine = bufferNote(props);
	return (
		<fieldset className="mt-5" aria-describedby={noteId}>
			<legend id={legendId} className="text-sm font-medium">
				Publish with
			</legend>
			<div className="mt-2 grid grid-cols-2 gap-2">
				{(["api", "buffer"] as const).map((method) => (
					<OptionCard
						key={method}
						method={method}
						title={methodLabel(method, props.platformName)}
						checked={props.chosen === method}
						current={props.current === method}
						disabled={method === other && disabledReason !== null}
						describedBy={
							method === other && disabledReason ? noteId : undefined
						}
						onChoose={() => props.onChoose(method)}
					/>
				))}
			</div>
			<div
				id={noteId}
				className="mt-2 text-xs text-slate-700 dark:text-slate-300"
			>
				{disabledReason ? (
					<p className="text-amber-900 dark:text-amber-200">{disabledReason}</p>
				) : null}
				{!disabledReason && bufferLine ? <p>{bufferLine}</p> : null}
			</div>
			{props.chosen === "buffer" && props.current === "api" ? (
				<MatchList
					handle={props.handle}
					match={props.match}
					chosen={props.chosenBufferChannelId}
					onChoose={props.onChooseBufferChannel}
				/>
			) : null}
		</fieldset>
	);
}

function bufferNote(props: {
	chosen: "api" | "buffer";
	buffer: BufferUsage | null;
}): string | null {
	if (props.chosen !== "buffer") return null;
	return props.buffer
		? `No insights. ${props.buffer.used} of ${props.buffer.limit} Buffer channels used.`
		: "Uses your Buffer plan. No insights.";
}

function OptionCard(props: {
	method: "api" | "buffer";
	title: string;
	checked: boolean;
	current: boolean;
	disabled: boolean;
	describedBy: string | undefined;
	onChoose: () => void;
}) {
	return (
		<label
			className={
				props.disabled ? "block cursor-not-allowed" : "block cursor-pointer"
			}
		>
			<input
				type="radio"
				name="publish-with"
				value={props.method}
				checked={props.checked}
				disabled={props.disabled}
				aria-describedby={props.describedBy}
				onChange={props.onChoose}
				className="peer sr-only"
			/>
			<span
				className={`flex items-center gap-2.5 rounded-lg border-2 px-3 py-2 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600 ${props.checked ? "border-indigo-600 bg-indigo-50 dark:border-indigo-400 dark:bg-indigo-950" : "border-slate-200 dark:border-slate-700"} ${props.disabled ? "opacity-60" : "hover:border-indigo-300"}`}
			>
				<span
					aria-hidden="true"
					className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border-2 ${props.checked ? "border-indigo-600 dark:border-indigo-400" : "border-slate-500"}`}
				>
					{props.checked ? (
						<span className="h-2 w-2 rounded-full bg-indigo-600 dark:bg-indigo-400" />
					) : null}
				</span>
				<span className="text-sm font-medium">{props.title}</span>
				{props.current ? (
					<span className="ml-auto rounded bg-slate-100 px-1.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
						Current
					</span>
				) : null}
			</span>
		</label>
	);
}

function MatchList(props: {
	handle: string;
	match: BufferMatchState;
	chosen: string | undefined;
	onChoose: (vendorChannelId: string) => void;
}) {
	const { match } = props;
	if (match.kind === "idle") return null;
	if (match.kind === "loading") {
		return (
			<p
				role="status"
				className="mt-3 text-xs text-slate-700 dark:text-slate-300"
			>
				Looking for this account in Buffer...
			</p>
		);
	}
	if (match.kind === "error") {
		return (
			<p
				role="alert"
				className="mt-3 text-xs font-medium text-red-800 dark:text-red-200"
			>
				Your Buffer channels could not be read. Try again.
			</p>
		);
	}
	if (match.kind === "none") {
		return (
			<p
				role="status"
				className="mt-3 text-xs font-medium text-amber-900 dark:text-amber-200"
			>
				Connect {props.handle} to Buffer first, then come back.
			</p>
		);
	}
	return (
		<fieldset className="mt-3">
			<legend className="text-xs font-medium">
				Buffer channel for this account
			</legend>
			<ul className="mt-1 divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
				{match.options.map((option) => (
					<li key={option.vendorChannelId}>
						<label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-slate-50 dark:hover:bg-slate-800">
							<input
								type="radio"
								name="buffer-channel"
								value={option.vendorChannelId}
								checked={props.chosen === option.vendorChannelId}
								onChange={() => props.onChoose(option.vendorChannelId)}
								className="h-4 w-4 accent-indigo-600"
							/>
							<span className="flex-1">{option.displayName}</span>
							<span className="text-xs text-slate-700 dark:text-slate-300">
								{option.handle}
							</span>
						</label>
					</li>
				))}
			</ul>
		</fieldset>
	);
}
