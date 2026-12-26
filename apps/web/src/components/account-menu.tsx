import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { authClient } from "../auth-client";
import { profileSearch } from "../lib/search-schema";
import { Icon } from "./icon";

const ITEM_CLASS =
	"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-slate-900 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800";

/** The account button and its upward menu: Settings and Sign out. */
export function AccountMenu(props: { email: string; profile?: string }) {
	const [open, setOpen] = useState(false);
	const [signOutFailed, setSignOutFailed] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);

	function items(): HTMLElement[] {
		return Array.from(
			rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
		);
	}

	useEffect(() => {
		if (!open) return;
		rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
		function onPointerDown(event: PointerEvent) {
			if (
				event.target instanceof Node &&
				!rootRef.current?.contains(event.target)
			) {
				setOpen(false);
			}
		}
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open]);

	function onKeyDown(event: KeyboardEvent) {
		if (!open) return;
		if (event.key === "Escape") {
			event.stopPropagation();
			setOpen(false);
			buttonRef.current?.focus();
			return;
		}
		if (event.key === "Tab") {
			setOpen(false);
			return;
		}
		const all = items();
		const index = all.findIndex((item) => item === document.activeElement);
		let next: number | null = null;
		if (event.key === "ArrowDown") next = (index + 1) % all.length;
		if (event.key === "ArrowUp") next = (index - 1 + all.length) % all.length;
		if (event.key === "Home") next = 0;
		if (event.key === "End") next = all.length - 1;
		if (next !== null) {
			event.preventDefault();
			all[next]?.focus();
		}
	}

	async function signOut() {
		setSignOutFailed(false);
		try {
			const { error } = await authClient.signOut();
			if (error) throw new Error(error.message);
			window.location.assign("/sign-in");
		} catch {
			setSignOutFailed(true);
		}
	}

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: key handling for the menu it wraps
		<div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
			<button
				ref={buttonRef}
				type="button"
				aria-expanded={open}
				aria-haspopup="menu"
				aria-controls={open ? "account-menu" : undefined}
				onClick={() => setOpen((value) => !value)}
				className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
			>
				<span
					aria-hidden="true"
					className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-slate-200 text-sm font-semibold uppercase text-slate-900 dark:bg-slate-700 dark:text-slate-100"
				>
					{props.email.charAt(0)}
				</span>
				<span
					title={props.email}
					className="min-w-0 flex-1 truncate text-sm font-medium"
				>
					<span className="sr-only">Account menu, </span>
					{props.email}
				</span>
				<Icon
					name="chevron"
					className={`h-4 w-4 shrink-0 text-slate-600 transition-transform dark:text-slate-400 ${open ? "" : "rotate-180"}`}
				/>
			</button>
			{open ? (
				<div className="absolute right-0 bottom-full left-0 z-30 mb-1 rounded-lg border border-slate-200 bg-white p-1 text-slate-900 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
					<p
						title={props.email}
						className="mb-1 truncate border-b border-slate-200 px-2 py-2 text-sm font-medium dark:border-slate-700"
					>
						{props.email}
					</p>
					<div id="account-menu" role="menu" aria-label="Account">
						<Link
							to="/settings"
							search={profileSearch(props.profile ?? "all")}
							role="menuitem"
							onClick={() => setOpen(false)}
							className={ITEM_CLASS}
						>
							<Icon name="settings" className="h-4 w-4" />
							Settings
						</Link>
						<button
							type="button"
							role="menuitem"
							onClick={signOut}
							className={ITEM_CLASS}
						>
							<Icon name="signout" className="h-4 w-4" />
							Sign out
						</button>
					</div>
					{signOutFailed ? (
						<p
							role="alert"
							className="px-2 py-1.5 text-xs text-red-700 dark:text-red-300"
						>
							Could not sign out. Try again.
						</p>
					) : null}
				</div>
			) : null}
		</div>
	);
}
