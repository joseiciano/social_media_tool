import { z } from "zod";
import type {
	AccountCandidate,
	AdapterCtx,
	Cred,
	PlatformId,
} from "../../contract/types";
import { PermanentError } from "../../errors";
import { callBuffer } from "./buffer-api";
import type { BufferSecret } from "./secret";

export const CHOOSE_ORGANIZATION_FIRST = "Choose a Buffer organization first.";
export const LOCKED_REASON = "Locked in Buffer";
export const DISCONNECTED_REASON =
	"Disconnected in Buffer: reconnect it in Buffer";

/** Buffer's `service` value to this tool's platform. A service not listed here is left out. */
export const SERVICE_PLATFORMS: Readonly<Record<string, PlatformId>> = {
	twitter: "x",
	linkedin: "linkedin",
	tiktok: "tiktok",
	bluesky: "bluesky",
	youtube: "youtube",
};

export const CHANNELS_QUERY = `query Channels($organizationId: OrganizationId!) {
  channels(input: { organizationId: $organizationId }) {
    id
    name
    displayName
    service
    serviceId
    isLocked
    isDisconnected
    type
  }
}`;

export const ChannelsData = z.object({
	channels: z.array(
		z.object({
			id: z.string().min(1),
			name: z.string(),
			displayName: z.string().nullish(),
			service: z.string(),
			serviceId: z.string().min(1),
			isLocked: z.boolean().nullish(),
			isDisconnected: z.boolean().nullish(),
			type: z.string().nullish(),
		}),
	),
});
export type BufferChannelRecord = z.infer<
	typeof ChannelsData
>["channels"][number];

export function disabledReasonOf(
	channel: Pick<BufferChannelRecord, "isLocked" | "isDisconnected">,
): string | undefined {
	if (channel.isLocked) return LOCKED_REASON;
	if (channel.isDisconnected) return DISCONNECTED_REASON;
	return undefined;
}

/** The candidates of one platform from Buffer's channel list. Locked and disconnected channels stay, with a reason. */
export function candidatesOf(
	channels: readonly BufferChannelRecord[],
	platform: PlatformId,
): AccountCandidate[] {
	return channels.flatMap((channel) => {
		if (SERVICE_PLATFORMS[channel.service] !== platform) return [];
		const disabledReason = disabledReasonOf(channel);
		return [
			{
				platform,
				externalAccountId: channel.serviceId,
				vendorChannelId: channel.id,
				handle: channel.name,
				displayName: channel.displayName || channel.name,
				...(disabledReason ? { disabledReason } : {}),
			},
		];
	});
}

/** The chosen organization's channels for `platform`. One Buffer call. */
export async function listChannels(
	ctx: AdapterCtx,
	cred: Cred<BufferSecret>,
	organizationId: string,
	platform: PlatformId,
): Promise<AccountCandidate[]> {
	const data = await callBuffer(
		ctx,
		{
			accessToken: cred.secret.accessToken,
			query: CHANNELS_QUERY,
			variables: { organizationId },
			operation: "Channels",
		},
		ChannelsData,
	);
	return candidatesOf(data.channels, platform);
}

export function requireOrganization(secret: BufferSecret): string {
	if (!secret.organizationId) {
		throw new PermanentError({
			message: "No Buffer organization is chosen.",
			userMessage: CHOOSE_ORGANIZATION_FIRST,
		});
	}
	return secret.organizationId;
}
