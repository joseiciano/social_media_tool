import { describe, expect, it } from "vitest";
import {
	readStoredTheme,
	resolveTheme,
	storeTheme,
	systemPrefersDark,
	THEME_SCRIPT,
} from "./theme";

function memoryStorage(initial?: string) {
	let value = initial ?? null;
	return {
		getItem: () => value,
		setItem: (_key: string, next: string) => {
			value = next;
		},
	};
}

const throwingStorage = () => {
	throw new Error("blocked");
};

describe("resolveTheme", () => {
	it("follows the device setting when nothing is stored", () => {
		expect(resolveTheme(null, true)).toBe("dark");
		expect(resolveTheme(null, false)).toBe("light");
	});

	it("lets a stored choice win over the device setting", () => {
		expect(resolveTheme("light", true)).toBe("light");
		expect(resolveTheme("dark", false)).toBe("dark");
	});

	it("ignores a stored value that is not a theme", () => {
		expect(resolveTheme("purple", true)).toBe("dark");
		expect(resolveTheme("", false)).toBe("light");
	});
});

describe("readStoredTheme and storeTheme", () => {
	it("round-trips a choice", () => {
		const storage = memoryStorage();
		storeTheme("dark", () => storage);
		expect(readStoredTheme(() => storage)).toBe("dark");
	});

	it("returns null for nothing stored or a bad value", () => {
		expect(readStoredTheme(() => memoryStorage())).toBeNull();
		expect(readStoredTheme(() => memoryStorage("blue"))).toBeNull();
	});

	it("does not throw when storage is blocked", () => {
		expect(readStoredTheme(throwingStorage)).toBeNull();
		expect(() => storeTheme("dark", throwingStorage)).not.toThrow();
	});
});

describe("systemPrefersDark", () => {
	it("reads the media query and survives a missing matchMedia", () => {
		expect(systemPrefersDark(() => ({ matches: true }))).toBe(true);
		expect(systemPrefersDark(() => ({ matches: false }))).toBe(false);
		expect(systemPrefersDark(throwingStorage)).toBe(false);
	});
});

describe("THEME_SCRIPT", () => {
	it("reads only the theme key and the color-scheme query", () => {
		expect(THEME_SCRIPT).toContain('localStorage.getItem("theme")');
		expect(THEME_SCRIPT).toContain("(prefers-color-scheme: dark)");
		expect(THEME_SCRIPT).not.toMatch(/fetch|location|cookie|innerHTML/);
	});
});
