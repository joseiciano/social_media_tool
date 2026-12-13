import type { Profile } from "@app/workspace";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icon";
import { ACCEPT } from "./file-check";
import { DOT_CLASS } from "./profile-color";

const PRIMARY =
	"inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700";

/**
 * "Upload to <profile>" when one profile is selected, else an "Upload video" menu button that asks
 * for the profile. Both open the same file picker; the picked file goes to `onPick` with the profile.
 */
export function UploadControl(props: {
	profiles: Profile[];
	/** The selected profile, or undefined for all profiles. */
	selected: Profile | undefined;
	onPick: (file: File, profileId: string) => void;
}) {
	const input = useRef<HTMLInputElement | null>(null);
	const target = useRef<string | null>(null);
	const trigger = useRef<HTMLButtonElement | null>(null);
	const items = useRef<(HTMLButtonElement | null)[]>([]);
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!open) return;
		const close = (event: MouseEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("mousedown", close);
		return () => document.removeEventListener("mousedown", close);
	}, [open]);

	useEffect(() => {
		if (open) items.current[0]?.focus();
	}, [open]);

	function choose(profileId: string) {
		target.current = profileId;
		setOpen(false);
		input.current?.click();
	}

	const picker = (
		<input
			ref={input}
			type="file"
			accept={ACCEPT}
			tabIndex={-1}
			aria-label="Choose a video file"
			className="sr-only"
			onChange={(event) => {
				const file = event.target.files?.[0];
				const profileId = target.current;
				event.target.value = "";
				if (file && profileId) props.onPick(file, profileId);
			}}
		/>
	);

	if (props.profiles.length === 0) return null;

	if (props.selected) {
		const profile = props.selected;
		return (
			<div>
				<button
					type="button"
					onClick={() => choose(profile.id)}
					className={PRIMARY}
				>
					<Icon name="upload" className="h-4 w-4" />
					Upload to {profile.name}
				</button>
				{picker}
			</div>
		);
	}

	function onMenuKey(event: React.KeyboardEvent) {
		const list = items.current.filter((item) => item !== null);
		const index = list.indexOf(document.activeElement as HTMLButtonElement);
		if (event.key === "Escape") {
			event.preventDefault();
			setOpen(false);
			trigger.current?.focus();
		} else if (event.key === "ArrowDown") {
			event.preventDefault();
			list[(index + 1) % list.length]?.focus();
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			list[(index - 1 + list.length) % list.length]?.focus();
		} else if (event.key === "Home") {
			event.preventDefault();
			list[0]?.focus();
		} else if (event.key === "End") {
			event.preventDefault();
			list.at(-1)?.focus();
		} else if (event.key === "Tab") {
			setOpen(false);
		}
	}

	return (
		<div ref={root} className="relative">
			<button
				ref={trigger}
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => setOpen((value) => !value)}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown") {
						event.preventDefault();
						setOpen(true);
					}
				}}
				className={PRIMARY}
			>
				<Icon name="upload" className="h-4 w-4" />
				Upload video
				<Icon name="chevron" className="h-4 w-4" />
			</button>
			{picker}
			{open ? (
				<div
					role="menu"
					aria-label="Upload to profile"
					tabIndex={-1}
					onKeyDown={onMenuKey}
					className="absolute top-11 left-0 z-30 sm:right-0 sm:left-auto w-52 rounded-lg border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
				>
					<p
						aria-hidden="true"
						className="px-2 py-1 text-xs text-slate-600 dark:text-slate-400"
					>
						Upload to profile
					</p>
					{props.profiles.map((profile, index) => (
						<button
							key={profile.id}
							ref={(node) => {
								items.current[index] = node;
							}}
							type="button"
							role="menuitem"
							tabIndex={-1}
							onClick={() => choose(profile.id)}
							className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 focus-visible:bg-slate-100 focus-visible:outline-2 focus-visible:outline-indigo-600 dark:hover:bg-slate-800 dark:focus-visible:bg-slate-800"
						>
							<span
								aria-hidden="true"
								className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DOT_CLASS[profile.color]}`}
							/>
							<span className="truncate">{profile.name}</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}
