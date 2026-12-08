export type Theme = "light" | "dark";

export const THEME_KEY = "theme";

/** Runs in the document head before first paint. Same rule as `resolveTheme`, kept as a string so it runs without the bundle. */
export const THEME_SCRIPT = `(function(){try{var t=null;try{t=localStorage.getItem("theme")}catch(e){}var d=t==="dark"||(t!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d)}catch(e){}})();`;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function isTheme(value: unknown): value is Theme {
	return value === "light" || value === "dark";
}

/** A stored choice wins; otherwise the device setting decides. */
export function resolveTheme(
	stored: string | null,
	prefersDark: boolean,
): Theme {
	if (isTheme(stored)) return stored;
	return prefersDark ? "dark" : "light";
}

export function readStoredTheme(
	getStorage: () => StorageLike = () => localStorage,
): Theme | null {
	try {
		const value = getStorage().getItem(THEME_KEY);
		return isTheme(value) ? value : null;
	} catch {
		return null;
	}
}

export function storeTheme(
	theme: Theme,
	getStorage: () => StorageLike = () => localStorage,
): void {
	try {
		getStorage().setItem(THEME_KEY, theme);
	} catch {
		// Blocked storage: the theme still applies for this page view.
	}
}

export function systemPrefersDark(
	match: (query: string) => { matches: boolean } = (query) =>
		window.matchMedia(query),
): boolean {
	try {
		return match("(prefers-color-scheme: dark)").matches;
	} catch {
		return false;
	}
}

export function currentTheme(): Theme {
	return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/** Switch the page to this theme and remember it on this device. */
export function chooseTheme(theme: Theme): void {
	document.documentElement.classList.toggle("dark", theme === "dark");
	storeTheme(theme);
}
