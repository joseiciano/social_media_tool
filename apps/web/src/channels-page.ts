import { getChannelStats, hasQueuedPostsSource } from "@app/channel-stats";
import {
	type AccountChoice,
	bufferSwitchPlatforms,
	type ChannelRef,
	expiresWithinWarning,
	getBufferUsage,
	getChoice,
	getCredentialProvider,
	listChannelHealth,
	listChannels,
	listProviders,
	type PlatformId,
	type ProviderId,
	signInExpiresAt,
} from "@app/connections";
import { listProfiles } from "@app/workspace";
import { keyRingFor } from "./connect-handlers";
import { ALL_PROFILES } from "./lib/search-schema";

export type ChannelCardData = {
	id: string;
	profileId: string;
	platform: PlatformId;
	/** The provider that holds the sign-in: Reconnect goes to its `/connect/<provider>/start`. */
	provider: ProviderId;
	handle: string;
	status: ChannelRef["status"];
	statusReason: string | null;
	publishVia: ChannelRef["publishVia"];
	queuedPosts: number;
	/** Ready-to-show text, "Not synced yet" until insights registers. */
	lastSync: string;
	/** False when the provider cannot revoke at the platform: Disconnect then says how to remove access there. */
	revokes: boolean;
	/** ISO time the access token stops working, or null when the provider has none. */
	accessExpiresAt: string | null;
	/**
	 * ISO time the sign-in ends for good, only while the account is connected and that time is within
	 * 7 days. The attention banner then shows "sign-in expires on <date>". Null otherwise.
	 */
	signInExpiresAt: string | null;
};

export type ConnectableProvider = {
	id: ProviderId;
	displayName: string;
	platforms: PlatformId[];
	configured: boolean;
	revokes: boolean;
	refreshes: boolean;
	connectInput?: { label: string; placeholder: string };
};

export type BufferUsage = { used: number; limit: number };

export type PickerCandidate = {
	vendorChannelId: string;
	platform: PlatformId | null;
	handle: string;
	displayName: string;
	/** The vendor's reason the account cannot be added. Such an account cannot be checked. */
	disabledReason: string | null;
};

/** The accounts a sign-in returned, for the picker. Holds no token. */
export type PickerData = {
	id: string;
	profileName: string;
	platform: PlatformId | null;
	candidates: PickerCandidate[];
	/** True when the accounts are Buffer channels or Buffer organizations. */
	viaBuffer: boolean;
	/** Buffer channels still free in the plan, or null when the plan limit is not known or this is no Buffer pick. */
	bufferRemaining: number | null;
};

export type ChannelsPageData = {
	channels: ChannelCardData[];
	/** The open account choice of this user, or null when none is asked for or it is gone or expired. */
	choice: PickerData | null;
	providers: ConnectableProvider[];
	/** "Buffer: N of M channels used". Null while the workspace has no Buffer credential or the limit is unknown. */
	buffer: BufferUsage | null;
	/** `wrong_account`: the handle the user signed in as, handed over once by a short-lived cookie. */
	signedInAs: string | null;
	/** Platforms whose accounts can switch between the platform API and Buffer. */
	switchPlatforms: PlatformId[];
	/** False until the scheduler registers queued posts: texts then leave out the post count. */
	showQueuedPosts: boolean;
};

/**
 * The data for the Channels page: the workspace's channels (one profile or all), their stats from
 * the registry and the providers this server knows. A profile id the workspace does not have is
 * ignored, like the app shell does, and shows all channels.
 */
export async function buildChannelsPage(input: {
	env: Env;
	workspaceId: string;
	profile: string | undefined;
	/** With `choice`: the signed-in user, who must own the choice. */
	userId?: string;
	choice?: string | undefined;
	signedInAs?: string | null | undefined;
}): Promise<ChannelsPageData> {
	const { env, workspaceId } = input;
	let wanted: string | undefined;
	if (input.profile && input.profile !== ALL_PROFILES) {
		const profiles = await listProfiles(workspaceId);
		if (profiles.some((profile) => profile.id === input.profile)) {
			wanted = input.profile;
		}
	}
	const scope = wanted ? { profileId: wanted } : {};
	const channels = await listChannels(workspaceId, scope);
	const health = new Map(
		(await listChannelHealth(workspaceId, scope)).map((entry) => [
			entry.channelId,
			entry,
		]),
	);
	const stats = await getChannelStats(
		workspaceId,
		channels.map((channel) => channel.id),
	);
	const now = new Date();
	const choice =
		input.choice && input.userId
			? await getChoice(workspaceId, input.userId, input.choice)
			: null;
	const providers = listProviders(env);
	const buffer = await getBufferUsage(
		{ env, keyRing: await keyRingFor(env) },
		workspaceId,
	);
	return {
		choice: choice ? await pickerData(workspaceId, choice, buffer) : null,
		channels: channels.flatMap((channel): ChannelCardData[] => {
			if (!channel.profileId) return [];
			const credential = health.get(channel.id);
			const stat = stats.get(channel.id);
			const endsAt = credential
				? signInExpiresAt({
						accessExpiresAt: credential.accessExpiresAt,
						refreshExpiresAt: credential.refreshExpiresAt,
						canRefresh:
							providers.find((entry) => entry.id === channel.provider)
								?.refreshes ?? true,
					})
				: null;
			return [
				{
					id: channel.id,
					profileId: channel.profileId,
					platform: channel.platform,
					provider: channel.provider,
					handle: channel.handle,
					status: channel.status,
					revokes:
						providers.find((entry) => entry.id === channel.provider)?.revokes ??
						false,
					statusReason: credential?.statusReason ?? null,
					publishVia: channel.publishVia,
					queuedPosts: stat?.queuedPosts ?? 0,
					lastSync: stat?.lastSync ?? "Not synced yet",
					accessExpiresAt: credential?.accessExpiresAt?.toISOString() ?? null,
					signInExpiresAt:
						channel.status === "active" && expiresWithinWarning(endsAt, now)
							? (endsAt?.toISOString() ?? null)
							: null,
				},
			];
		}),
		providers,
		buffer,
		switchPlatforms: bufferSwitchPlatforms(env),
		signedInAs: input.signedInAs ?? null,
		showQueuedPosts: hasQueuedPostsSource(),
	};
}

async function pickerData(
	workspaceId: string,
	choice: AccountChoice,
	buffer: BufferUsage | null,
): Promise<PickerData> {
	const profiles = await listProfiles(workspaceId);
	const viaBuffer =
		(await getCredentialProvider(workspaceId, choice.credentialId)) ===
		"buffer";
	return {
		id: choice.id,
		profileName:
			profiles.find((profile) => profile.id === choice.profileId)?.name ??
			"this profile",
		platform: choice.platform,
		viaBuffer,
		bufferRemaining:
			viaBuffer && buffer ? Math.max(0, buffer.limit - buffer.used) : null,
		candidates: choice.candidates.map((candidate) => ({
			vendorChannelId: candidate.vendorChannelId,
			platform: candidate.platform,
			handle: candidate.handle,
			displayName: candidate.displayName,
			disabledReason: candidate.disabledReason ?? null,
		})),
	};
}
