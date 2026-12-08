/** Thrown when Fake platform code runs without `DEV_ROUTES=1`. */
export class FakePlatformDisabledError extends Error {
	readonly code = "fake_platform_disabled";

	constructor() {
		super("The Fake platform needs DEV_ROUTES=1.");
		this.name = "FakePlatformDisabledError";
	}
}

export function isFakeEnabled(env: { DEV_ROUTES?: string }): boolean {
	return env.DEV_ROUTES === "1";
}

export function assertFakeEnabled(env: { DEV_ROUTES?: string }): void {
	if (!isFakeEnabled(env)) throw new FakePlatformDisabledError();
}
