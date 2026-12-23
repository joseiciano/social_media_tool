import type { ProviderAdapter } from "./contract/adapter";
import type { PlatformId, ProviderId } from "./contract/types";
import { blueskyAdapter } from "./providers/bluesky/adapter";
import { createBufferAdapter } from "./providers/buffer";
import { fakeAdapter } from "./providers/fake/adapter";
import { isFakeEnabled } from "./providers/fake/enabled";
import { fakeBufferAdapter } from "./providers/fake-buffer/adapter";
import { linkedinAdapter } from "./providers/linkedin/adapter";
import { tiktokAdapter } from "./providers/tiktok/adapter";
import { xAdapter } from "./providers/x/adapter";
import { youtubeAdapter } from "./providers/youtube/adapter";

export class UnknownProviderError extends Error {
	readonly code = "unknown_provider";

	constructor() {
		super("No provider has this id.");
		this.name = "UnknownProviderError";
	}
}

export type ProviderListing = {
	id: ProviderId;
	displayName: string;
	platforms: PlatformId[];
	configured: boolean;
	/** True when the provider can revoke a sign-in at the platform. */
	revokes: boolean;
	/** True when the provider can refresh an access token with a refresh token. */
	refreshes: boolean;
	/** The label and placeholder of the connect panel's text field, when the provider has its own. */
	connectInput?: { label: string; placeholder: string };
};

/**
 * Every direct provider module adds its adapter here. Buffer reads this list for each platform's static data, and
 * `adapters` lists it first.
 */
const directAdapters: ProviderAdapter[] = [
	blueskyAdapter,
	youtubeAdapter,
	linkedinAdapter,
	xAdapter,
	tiktokAdapter,
];

const bufferAdapter = createBufferAdapter({ directAdapters });

/**
 * The one list of adapters. Exactly one `buffer` adapter is listed: with `DEV_ROUTES=1` the Fake platform and the dev-only
 * Fake Buffer, otherwise the real Buffer adapter. A deployed Worker never has either Fake.
 */
function adapters(env: Env): ProviderAdapter[] {
	return [
		...directAdapters,
		...(isFakeEnabled(env)
			? [fakeAdapter, fakeBufferAdapter]
			: [bufferAdapter]),
	];
}

/** Returns the adapter or throws `UnknownProviderError`. */
export function getAdapter(providerId: string, env: Env): ProviderAdapter {
	const adapter = adapters(env).find((entry) => entry.id === providerId);
	if (!adapter) throw new UnknownProviderError();
	return adapter;
}

export function listProviders(env: Env): ProviderListing[] {
	return adapters(env).map((adapter) => ({
		id: adapter.id,
		displayName: adapter.displayName,
		platforms: adapter.platforms,
		configured: adapter.isConfigured(env),
		revokes: adapter.capabilities.revoke,
		refreshes: adapter.capabilities.refresh,
		...(adapter.connectInput ? { connectInput: adapter.connectInput } : {}),
	}));
}
