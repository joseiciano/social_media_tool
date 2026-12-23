import {
	getAdapter,
	listProviders,
	PermanentError,
	type PlatformId,
	providerDisplayName,
	UnknownProviderError,
	type VideoRules,
} from "@app/connections";
import {
	type CheckedVideo,
	type CheckResult,
	checkVideo,
	type Problem,
} from "./check-video";

/** How a check finds its rules: the platform's own adapter, or the `buffer` adapter's rules for the platform. */
export type CheckVia = "api" | "buffer";

/** The platform's video rules, or `undefined` when no adapter is registered for it. Does not need the provider to be configured. */
export function rulesFor(
	env: Env,
	platform: PlatformId,
	via: CheckVia = "api",
): VideoRules | undefined {
	try {
		return getAdapter(via === "buffer" ? "buffer" : platform, env).videoRules(
			platform,
		);
	} catch (error) {
		if (
			error instanceof UnknownProviderError ||
			(via === "buffer" && error instanceof PermanentError)
		)
			return undefined;
		throw error;
	}
}

/** Looks up the rules, then checks. `undefined` when no adapter has rules for the platform. */
export function checkVideoForPlatform(
	env: Env,
	video: CheckedVideo,
	platform: PlatformId,
	via: CheckVia = "api",
): CheckResult | undefined {
	const rules = rulesFor(env, platform, via);
	return rules ? checkVideo({ video, platform, rules }) : undefined;
}

export type PlatformCheck = {
	platform: PlatformId;
	name: string;
	ok: boolean;
	problems: Problem[];
};

const PLATFORM_ORDER: PlatformId[] = [
	"linkedin",
	"x",
	"tiktok",
	"bluesky",
	"youtube",
];

/** The platforms of the registered adapters, in the order of the chips. The `buffer` provider is a route to platforms, not a platform. */
export function checkedPlatforms(env: Env): PlatformId[] {
	const registered = listProviders(env)
		.map((provider) => provider.id)
		.filter((id): id is PlatformId => id !== "buffer");
	const known = PLATFORM_ORDER.filter((id) => registered.includes(id));
	return [...known, ...registered.filter((id) => !known.includes(id))];
}

/** One check per registered platform, computed now from the current rules. Never stored. */
export function checkVideoOnAllPlatforms(
	env: Env,
	video: CheckedVideo,
): PlatformCheck[] {
	return checkedPlatforms(env).flatMap((platform) => {
		const result = checkVideoForPlatform(env, video, platform);
		return result
			? [{ platform, name: providerDisplayName(platform), ...result }]
			: [];
	});
}
