import { useEffect, useState } from "react";
import { chooseTheme, currentTheme } from "../lib/theme";
import { ThemeSwitchView } from "./theme-switch-view";

/** The dark mode switch. The head script sets the class before hydration, so the state is read after mount. */
export function ThemeSwitch(props: { labelId?: string }) {
	const [dark, setDark] = useState(false);

	useEffect(() => {
		setDark(currentTheme() === "dark");
	}, []);

	function toggle() {
		const next = dark ? "light" : "dark";
		chooseTheme(next);
		setDark(next === "dark");
	}

	return (
		<ThemeSwitchView checked={dark} onToggle={toggle} labelId={props.labelId} />
	);
}
