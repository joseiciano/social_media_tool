import type { PlatformId } from "../contract/types";

const REAL_SWITCH_PLATFORMS: PlatformId[] = ["x", "youtube", "bluesky"];

/**
 * The platforms whose account id is the same for every app, so a channel can switch between the
 * platform API and Buffer (CON-011). `fake` is a dev-only addition, present only when `DEV_ROUTES=1`.
 */
export function bufferSwitchPlatforms(env: {
	DEV_ROUTES?: string | undefined;
}): PlatformId[] {
	return env.DEV_ROUTES === "1"
		? [...REAL_SWITCH_PLATFORMS, "fake"]
		: [...REAL_SWITCH_PLATFORMS];
}
