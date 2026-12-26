import { z } from "zod";
import { getBufferChannels } from "../buffer/get-buffer-channels";
import { readPlanLimits } from "../buffer/plan-limits";
import { bufferSwitchPlatforms } from "../buffer/switch-platforms";
import type { PlatformId, ProviderId } from "../contract/types";
import type { KeyRing } from "../crypto/key-ring";
import { isTypedError, ReconnectNeededError } from "../errors";
import { getAdapter, listProviders, UnknownProviderError } from "../registry";
import { getChannel, profileInWorkspace } from "../stores/channel-store";
import { ChannelNotFoundError } from "../stores/errors";
import {
	createAttempt,
	deleteExpiredAttempts,
	newState,
} from "./attempt-store";
import { logConnectEvent } from "./log";
import { offerAccounts } from "./offer-accounts";
import {
	type ConnectOutcome,
	ProviderIdSchema,
	resultLocation,
} from "./result-codes";
import { StagedSwitch } from "./staged-changes";

export const StartQuery = z.object({
	intent: z
		.enum(["connect", "reconnect", "connect_buffer", "switch_to_api"])
		.default("connect"),
	profile: z.uuid().optional(),
	platform: z
		.enum(["linkedin", "x", "tiktok", "bluesky", "youtube", "fake"])
		.optional(),
	channel: z.uuid().optional(),
	hint: z.string().max(200).optional(),
	/** `switch_to_api`: the staged changes as JSON, kept on the attempt until the sign-in returns. */
	staged: z.string().max(500).optional(),
});

export type StartResult =
	| { kind: "redirect"; location: string }
	| { kind: "result"; location: string; outcome: ConnectOutcome };

function parseStaged(raw: string): StagedSwitch | null {
	try {
		const parsed = StagedSwitch.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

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
	let stagedChanges: StagedSwitch | undefined;
	if (query.data.staged !== undefined) {
		const staged = parseStaged(query.data.staged);
		if (query.data.intent !== "switch_to_api" || !staged) {
			return refuse("invalid_request", "bad_staged");
		}
		stagedChanges = staged;
	}
	if (
		query.data.channel ||
		query.data.intent === "reconnect" ||
		query.data.intent === "switch_to_api"
	) {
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
		if (query.data.intent === "switch_to_api") {
			// Only a Buffer channel of a switchable platform signs in at its own platform's provider.
			if (
				channel.publishVia !== "buffer" ||
				channel.platform !== adapter.id ||
				!bufferSwitchPlatforms(env).includes(channel.platform)
			) {
				return refuse("invalid_request", "not_switchable");
			}
			platform = channel.platform;
			profileId = channel.profileId ?? undefined;
		}
	}
	// Buffer is reached only through `connect_buffer`, and `connect_buffer` only at Buffer.
	if (
		query.data.intent !== "reconnect" &&
		(query.data.intent === "connect_buffer") !== (adapter.id === "buffer")
	) {
		return refuse("invalid_request", "intent_provider_mismatch");
	}
	if (!platform || !adapter.platforms.includes(platform)) {
		return refuse("invalid_request", "bad_platform");
	}
	if (!profileId) return refuse("invalid_request", "no_profile");
	if (!(await profileInWorkspace(session.workspaceId, profileId))) {
		return refuse("invalid_request", "profile_not_in_workspace");
	}

	if (query.data.intent === "connect_buffer") {
		const reused = await reuseBufferSignIn({
			...input,
			profileId,
			platform,
			refuse,
		});
		if (reused) return reused;
	}

	if (
		stagedChanges?.profileId &&
		!(await profileInWorkspace(session.workspaceId, stagedChanges.profileId))
	) {
		return refuse("invalid_request", "profile_not_in_workspace");
	}

	await deleteExpiredAttempts(session.workspaceId);
	let begin: Awaited<ReturnType<typeof adapter.beginAuthorization>>;
	try {
		begin = await adapter.beginAuthorization(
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
	} catch (error) {
		if (!isTypedError(error)) throw error;
		return refuse("failed", error.name);
	}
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
		...(stagedChanges ? { stagedChanges } : {}),
		pending: begin.pending,
	});
	logConnectEvent("authorization_started", {
		provider: adapter.id,
		workspaceId: session.workspaceId,
		requestId,
	});
	return { kind: "redirect", location: begin.url };
}

/**
 * With an active Buffer credential "Through Buffer" skips the Buffer sign-in: it lists that
 * credential's channels for the platform and stores them as an account choice. Returns null when
 * there is no usable credential, so the caller starts the sign-in.
 */
async function reuseBufferSignIn(input: {
	env: Env;
	keyRing: KeyRing;
	session: { userId: string; workspaceId: string };
	requestId: string;
	fetch?: typeof fetch;
	profileId: string;
	platform: PlatformId;
	refuse: (code: ConnectOutcome["code"], reason: string) => StartResult;
}): Promise<StartResult | null> {
	const { session } = input;
	const deps = {
		env: input.env,
		keyRing: input.keyRing,
		requestId: input.requestId,
		...(input.fetch ? { fetch: input.fetch } : {}),
	};
	let listed: Awaited<ReturnType<typeof getBufferChannels>>;
	try {
		listed = await getBufferChannels(deps, session.workspaceId, input.platform);
		if (listed) await readPlanLimits(deps, session.workspaceId);
	} catch (error) {
		// A sign-in the vendor no longer accepts is marked `reconnect_needed`: sign in again.
		if (error instanceof ReconnectNeededError) return null;
		return input.refuse("failed", "buffer_channels_unreadable");
	}
	if (!listed) return null;
	const offered = await offerAccounts({
		workspaceId: session.workspaceId,
		userId: session.userId,
		credentialId: listed.credentialId,
		profileId: input.profileId,
		platform: input.platform,
		candidates: listed.accounts,
		viaBuffer: true,
		provider: "buffer",
	});
	if (offered.kind === "failed") {
		return input.refuse(offered.code, offered.reason);
	}
	const outcome: ConnectOutcome = {
		code: offered.code,
		provider: "buffer",
		...offered.extra,
	};
	return { kind: "result", location: resultLocation(outcome), outcome };
}
