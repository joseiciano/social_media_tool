import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useId,
	useRef,
} from "react";
import { Icon } from "../icon";

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab and Shift+Tab inside the panel. */
function trapTab(event: KeyboardEvent<HTMLDialogElement>) {
	if (event.key !== "Tab") return;
	const items = Array.from(
		event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE),
	).filter((item) => !item.hidden && item.getClientRects().length > 0);
	const first = items[0];
	const last = items[items.length - 1];
	if (!first || !last) return;
	const active = document.activeElement;
	if (event.shiftKey && (active === first || active === event.currentTarget)) {
		event.preventDefault();
		last.focus();
	} else if (!event.shiftKey && active === last) {
		event.preventDefault();
		first.focus();
	}
}

const BASE_CLASS =
	"fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100";
const FULL_ON_PHONE_CLASS =
	"max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0";
const SIDE_CLASS =
	"md:inset-y-0 md:right-0 md:left-auto md:mr-0 md:h-dvh md:max-h-none md:w-[28rem] md:max-w-none md:rounded-none md:border-y-0 md:border-r-0";

/**
 * A modal panel: a right-hand side panel from 768px, a dialog on a phone. It traps focus, closes on
 * Escape or the Close button and gives focus back to the element that opened it.
 * `placement="center"` shows a centered dialog on every width (the post details); `fallbackFocus`
 * names where focus goes when the opener is gone or was the page itself (opened from an address).
 * Tickets 07, 09 and 11 reuse it.
 */
export function SidePanel(props: {
	open: boolean;
	title: string;
	onClose: () => void;
	children: ReactNode;
	placement?: "side" | "center";
	/** A wider dialog (the composer's two columns). Only with `placement="center"`. */
	wide?: boolean;
	/** Fills the screen under 640px (the Insights history dialogs). Only with `placement="center"`. */
	fullOnPhone?: boolean;
	fallbackFocus?: () => HTMLElement | null;
}) {
	const { open, onClose, fallbackFocus } = props;
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const openerRef = useRef<HTMLElement | null>(null);
	const titleId = useId();

	useEffect(() => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		if (open && !dialog.open) {
			const active = document.activeElement;
			openerRef.current =
				active instanceof HTMLElement && active !== document.body
					? active
					: null;
			dialog.showModal();
		}
		if (!open && dialog.open) {
			dialog.close();
			const opener = openerRef.current;
			openerRef.current = null;
			opener?.focus();
			if (!opener?.isConnected || document.activeElement !== opener) {
				fallbackFocus?.()?.focus();
			}
		}
	}, [open, fallbackFocus]);

	return (
		<dialog
			ref={dialogRef}
			aria-labelledby={titleId}
			onCancel={(event) => {
				event.preventDefault();
				onClose();
			}}
			onKeyDown={trapTab}
			className={`${props.wide ? BASE_CLASS.replace("max-w-lg", "max-w-3xl") : BASE_CLASS} ${props.placement === "center" ? "" : SIDE_CLASS} ${props.fullOnPhone ? FULL_ON_PHONE_CLASS : ""}`}
		>
			<div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-700">
				<h2 id={titleId} className="text-base font-semibold">
					{props.title}
				</h2>
				<button
					type="button"
					onClick={onClose}
					className="rounded-md p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
				>
					<Icon name="close" />
					<span className="sr-only">Close</span>
				</button>
			</div>
			{open ? <div className="px-5 py-4">{props.children}</div> : null}
		</dialog>
	);
}
