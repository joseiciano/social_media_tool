import { Icon } from "./icon";

type ThemeSwitchViewProps = {
	/** Drives `aria-checked` only. The look comes from the `dark` class, so it is right before React mounts. */
	checked: boolean;
	onToggle: () => void;
	/** Id of a visible label. Without it the switch carries a screen reader label. */
	labelId?: string;
};

export function ThemeSwitchView(props: ThemeSwitchViewProps) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={props.checked}
			aria-labelledby={props.labelId}
			onClick={props.onToggle}
			className="inline-flex items-center rounded-full"
		>
			{props.labelId ? null : <span className="sr-only">Dark mode</span>}
			<span
				aria-hidden="true"
				className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full bg-slate-500 transition-colors dark:bg-indigo-700"
			>
				<span className="absolute left-0.5 grid h-5 w-5 place-items-center rounded-full bg-white text-slate-700 shadow transition-transform dark:translate-x-5">
					<Icon name="sun" className="h-3 w-3 dark:hidden" />
					<Icon name="moon" className="hidden h-3 w-3 dark:block" />
				</span>
			</span>
		</button>
	);
}
