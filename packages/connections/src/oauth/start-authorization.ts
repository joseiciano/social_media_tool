import { z } from "zod";
import type { PlatformId, ProviderId } from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { getAdapter, listProviders, UnknownProviderError } from "../registry";
import { getChannel, profileInWorkspace } from "../stores/channel-store";
import { ChannelNotFoundError } from "../stores/errors";
import {
	createAttempt,
	deleteExpiredAttempts,
	newState,
} from "./attempt-store";
import { logConnectEvent } from "./log";
import {
	type ConnectOutcome,
	ProviderIdSchema,
	resultLocation,
} from "./result-codes";

export const StartQuery = z.object({
	intent: z.enum(["connect", "reconnect"]).default("connect"),
	profile: z.uuid().optional(),
	platform: z
		.enum(["linkedin", "x", "tiktok", "bluesky", "youtube", "fake"])
		.optional(),
	channel: z.uuid().optional(),
	hint: z.string().max(200).optional(),
});

export type StartResult =
	| { kind: "redirect"; location: string }
	| { kind: "result"; location: string; outcome: ConnectOutcome };

export function redirectUriFor(env: Env, provider: string): string {
	return new URL(
		`/connect/${provider}/callback`,
		env.BETTER_AUTH_URL,
	).toString();
}

/**
 * Begin a sign-in at a provider. The session workspace owns the profile and channel, the provider
 * is configured, and the attempt is stored under the hash of the state the adapter returns.
 * Every refusal is a `/channels` result code.
 */
export async function startAuthorization(input: {
	env: Env;
	keyRing: KeyRing;
	session: { userId: string; workspaceId: string };
	provider: string;
	query: URLSearchParams;
	requestId: string;
	fetch?: typeof fetch;
}): Promise<StartResult> {
	const { env, session, requestId } = input;
	const knownProvider = ProviderIdSchema.safeParse(input.provider);
	const provider: ProviderId | undefined = knownProvider.success
		? knownProvider.data
		: undefined;
	const refuse = (
		code: ConnectOutcome["code"],
		reason: string,
	): StartResult => {
		const outcome: ConnectOutcome = { code, ...(provider ? { provider } : {}) };
		logConnectEvent("authorization_failed", {
			provider,
			workspaceId: session.workspaceId,
			requestId,
			reason,
		});
		return { kind: "result", location: resultLocation(outcome), outcome };
	};

	const query = StartQuery.safeParse(Object.fromEntries(input.query));
	if (!query.success) return refuse("invalid_request", "bad_query");

	let adapter: ReturnType<typeof getAdapter>;
	try {
		adapter = getAdapter(input.provider, env);
	} catch (error) {
		if (error instanceof UnknownProviderError) {
			return refuse("not_configured", "unknown_provider");
		}
		throw error;
	}
	const listing = listProviders(env).find((entry) => entry.id === adapter.id);
	if (!listing?.configured) return refuse("not_configured", "not_configured");

	let platform: PlatformId | undefined =
		query.data.platform ??
		(adapter.platforms.length === 1 ? adapter.platforms[0] : undefined);
	let profileId = query.data.profile;
	if (query.data.channel || query.data.intent === "reconnect") {
		if (!query.data.channel) return refuse("invalid_request", "no_channel");
		let channel: Awaited<ReturnType<typeof getChannel>>;
		try {
			channel = await getChannel(session.workspaceId, query.data.channel);
		} catch (error) {
			if (error instanceof ChannelNotFoundError) {
				return refuse("invalid_request", "channel_not_in_workspace");
			}
			throw error;
		}
		if (query.data.intent === "reconnect") {
			// A reconnect signs in again at the channel's own provider, for the channel's own platform and profile.
			if (channel.provider !== adapter.id) {
				return refuse("invalid_request", "provider_mismatch");
			}
			platform = channel.platform;
			profileId = channel.profileId ?? undefined;
		}
	}
	if (!platform || !adapter.platforms.includes(platform)) {
		return refuse("invalid_request", "bad_platform");
	}
	if (!profileId) return refuse("invalid_request", "no_profile");
	if (!(await profileInWorkspace(session.workspaceId, profileId))) {
		return refuse("invalid_request", "profile_not_in_workspace");
	}

	await deleteExpiredAttempts(session.workspaceId);
	const begin = await adapter.beginAuthorization(
		{
			env,
			fetch: input.fetch ?? globalThis.fetch.bind(globalThis),
			log: () => undefined,
			now: () => new Date(),
		},
		{
			redirectUri: redirectUriFor(env, adapter.id),
			state: newState(),
			...(query.data.hint ? { hint: query.data.hint } : {}),
		},
	);
	await createAttempt({
		keyRing: input.keyRing,
		state: begin.state,
		workspaceId: session.workspaceId,
		userId: session.userId,
		provider: adapter.id,
		intent: query.data.intent,
		profileId,
		platform,
		channelId: query.data.channel ?? null,
		pending: begin.pending,
	});
	logConnectEvent("authorization_started", {
		provider: adapter.id,
		workspaceId: session.workspaceId,
		requestId,
	});
	return { kind: "redirect", location: begin.url };
}
