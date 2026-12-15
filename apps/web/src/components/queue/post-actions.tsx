import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
	cancelPost,
	type PostDetails,
	reschedulePost,
	retryPost,
} from "../../server/posts";
import { instantOf, timeProblem, type When } from "../composer/composer-model";
import { scheduleFailureMessage } from "../composer/schedule-failure";
import { TimeFields } from "../composer/time-fields";
import {
	type ActionMode,
	actionsOf,
	CANCEL_FAILED_LINE,
	CANCELLED_LINE,
	CONFIRM_LINE,
	movedLine,
	PUBLISHING_LINE,
	RESCHEDULE_FAILED_LINE,
	RETRY_FAILED_LINE,
	RETRY_STARTED_LINE,
	retryStateOf,
	startingWhen,
} from "./actions-model";

const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";
const SECONDARY = `rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 ${FOCUS}`;
const PRIMARY = `rounded-md bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
const DANGER = `rounded-md bg-red-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-900 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;

type FocusTarget =
	| "cancel"
	| "reschedule"
	| "keep"
	| "date"
	| "message"
	| "retry"
	| "do-not-retry";

/**
 * Cancel and Reschedule for a scheduled post, and the Close button. Cancel asks inline first (no second
 * dialog, so focus stays here); Reschedule opens the date and time fields. The result is a line in an
 * `aria-live` region; the Queue and the post reload.
 */
export function PostActions(props: {
	post: PostDetails | null;
	onClose: () => void;
}) {
	const { post } = props;
	const queryClient = useQueryClient();
	const [mode, setMode] = useState<ActionMode>("idle");
	const [when, setWhen] = useState<When>({ date: "", time: "" });
	const [now, setNow] = useState(() => new Date());
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [focusTo, setFocusTo] = useState<FocusTarget | null>(null);
	const cancelRef = useRef<HTMLButtonElement | null>(null);
	const rescheduleRef = useRef<HTMLButtonElement | null>(null);
	const keepRef = useRef<HTMLButtonElement | null>(null);
	const messageRef = useRef<HTMLParagraphElement | null>(null);
	const retryRef = useRef<HTMLButtonElement | null>(null);
	const doNotRetryRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (focusTo === null) return;
		const target =
			focusTo === "cancel"
				? cancelRef.current
				: focusTo === "reschedule"
					? rescheduleRef.current
					: focusTo === "keep"
						? keepRef.current
						: focusTo === "message"
							? messageRef.current
							: focusTo === "retry"
								? retryRef.current
								: focusTo === "do-not-retry"
									? doNotRetryRef.current
									: document.getElementById("reschedule-date");
		target?.focus();
		setFocusTo(null);
	}, [focusTo]);

	const reload = async () => {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: ["queue"] }),
			queryClient.invalidateQueries({ queryKey: ["post", post?.id] }),
		]);
	};

	const confirmCancel = async () => {
		if (!post || busy) return;
		setBusy(true);
		setError(null);
		try {
			await cancelPost({ data: { postId: post.id } });
			setMode("idle");
			setMessage(CANCELLED_LINE);
			setFocusTo("message");
		} catch (cause) {
			setError(await scheduleFailureMessage(cause, CANCEL_FAILED_LINE));
			setMode("idle");
			setFocusTo("cancel");
		} finally {
			setBusy(false);
			await reload();
		}
	};

	const retry = post ? retryStateOf(post) : null;
	const runRetry = async (confirmUnknown: boolean) => {
		if (!post || busy) return;
		setBusy(true);
		setError(null);
		try {
			await retryPost({
				data: {
					postId: post.id,
					...(confirmUnknown ? { confirmUnknown } : {}),
				},
			});
			setMode("idle");
			setMessage(RETRY_STARTED_LINE);
			setFocusTo("message");
		} catch (cause) {
			setError(await scheduleFailureMessage(cause, RETRY_FAILED_LINE));
			setMode("idle");
			setFocusTo("retry");
		} finally {
			setBusy(false);
			await reload();
		}
	};

	const problem = mode === "reschedule" ? timeProblem(when, now) : null;
	const save = async () => {
		if (!post || busy) return;
		const current = new Date();
		setNow(current);
		const late = timeProblem(when, current);
		const instant = instantOf(when);
		if (late || !instant) return;
		setBusy(true);
		setError(null);
		try {
			await reschedulePost({
				data: { postId: post.id, scheduledAt: instant.toISOString() },
			});
			setMode("idle");
			setMessage(movedLine(instant.toISOString()));
			setFocusTo("message");
		} catch (cause) {
			setError(await scheduleFailureMessage(cause, RESCHEDULE_FAILED_LINE));
			setFocusTo("date");
		} finally {
			setBusy(false);
			await reload();
		}
	};

	const offer = post ? actionsOf(post.status) : null;
	return (
		<>
			<p
				ref={messageRef}
				tabIndex={-1}
				aria-live="polite"
				className="mt-3 text-sm min-h-0 text-emerald-900 focus:outline-none dark:text-emerald-300"
			>
				{message}
			</p>
			{error ? (
				<p role="alert" className="mt-3 text-sm text-red-800 dark:text-red-300">
					{error}
				</p>
			) : null}
			{offer === "publishing" ? (
				<p className="mt-3 text-sm text-slate-700 dark:text-slate-300">
					{PUBLISHING_LINE}
				</p>
			) : null}
			{post && retry?.kind === "confirm" && mode === "confirm-retry" ? (
				<div className="mt-4 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
					<p id="retry-confirm-sentence" className="text-sm font-medium">
						{retry.sentence}
					</p>
					<div className="mt-3 flex flex-wrap gap-2">
						<button
							type="button"
							disabled={busy}
							aria-describedby="retry-confirm-sentence"
							onClick={() => void runRetry(true)}
							className={DANGER}
						>
							Retry anyway
						</button>
						<button
							ref={doNotRetryRef}
							type="button"
							aria-describedby="retry-confirm-sentence"
							disabled={busy}
							onClick={() => {
								setMode("idle");
								setFocusTo("retry");
							}}
							className={SECONDARY}
						>
							Do not retry
						</button>
					</div>
				</div>
			) : null}
			{post && offer === "buttons" && mode === "confirm-cancel" ? (
				<div className="mt-4 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
					<p className="text-sm font-medium">{CONFIRM_LINE}</p>
					<div className="mt-3 flex flex-wrap gap-2">
						<button
							type="button"
							disabled={busy}
							onClick={() => void confirmCancel()}
							className={DANGER}
						>
							Cancel post
						</button>
						<button
							ref={keepRef}
							type="button"
							disabled={busy}
							onClick={() => {
								setMode("idle");
								setFocusTo("cancel");
							}}
							className={SECONDARY}
						>
							Keep post
						</button>
					</div>
				</div>
			) : null}
			{post && offer === "buttons" && mode === "reschedule" ? (
				<form
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						void save();
					}}
					className="mt-4 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
				>
					<TimeFields
						idPrefix="reschedule"
						legend="New time"
						when={when}
						onChange={setWhen}
						problem={problem}
					/>
					<div className="mt-2 flex flex-wrap gap-2">
						<button
							type="submit"
							disabled={busy || problem !== null}
							className={PRIMARY}
						>
							Save
						</button>
						<button
							type="button"
							disabled={busy}
							onClick={() => {
								setMode("idle");
								setError(null);
								setFocusTo("reschedule");
							}}
							className={SECONDARY}
						>
							Discard
						</button>
					</div>
				</form>
			) : null}
			{retry?.kind === "blocked" ? (
				<p
					id="retry-blocked-reason"
					className="mt-3 text-sm text-slate-700 dark:text-slate-300"
				>
					{retry.reason}
					{retry.reconnect ? (
						<>
							{" "}
							<Link
								to="/channels"
								search={(previous) => ({
									profile: previous.profile,
									selected: post?.account.id,
								})}
								className="font-medium text-indigo-700 underline hover:no-underline dark:text-indigo-300"
							>
								Reconnect
							</Link>
						</>
					) : null}
					{retry.hint ? ` ${retry.hint}` : ""}
				</p>
			) : null}
			<div className="mt-5 flex flex-wrap justify-end gap-2">
				{retry && retry.kind !== "none" && mode !== "confirm-retry" ? (
					<button
						ref={retryRef}
						type="button"
						aria-disabled={retry.kind === "blocked" || busy}
						aria-describedby={
							retry.kind === "blocked" ? "retry-blocked-reason" : undefined
						}
						onClick={() => {
							if (retry.kind === "blocked" || busy) return;
							setError(null);
							if (retry.kind === "confirm") {
								setMode("confirm-retry");
								setFocusTo("do-not-retry");
								return;
							}
							void runRetry(false);
						}}
						className={`${PRIMARY} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
					>
						Retry now
					</button>
				) : null}
				{post && offer === "buttons" && mode === "idle" ? (
					<>
						<button
							ref={cancelRef}
							type="button"
							onClick={() => {
								setError(null);
								setMode("confirm-cancel");
								setFocusTo("keep");
							}}
							className={SECONDARY}
						>
							Cancel post
						</button>
						<button
							ref={rescheduleRef}
							type="button"
							onClick={() => {
								setError(null);
								setWhen(startingWhen(post.scheduledAt));
								setNow(new Date());
								setMode("reschedule");
								setFocusTo("date");
							}}
							className={SECONDARY}
						>
							Reschedule
						</button>
					</>
				) : null}
				<button type="button" onClick={props.onClose} className={SECONDARY}>
					Close
				</button>
			</div>
		</>
	);
}
