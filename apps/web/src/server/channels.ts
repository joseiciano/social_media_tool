import { env } from "cloudflare:workers";
import {
	type ChannelRef,
	listChannels,
	listProviders,
	type PlatformId,
	type ProviderId,
} from "@app/connections";
import { listProfiles } from "@app/workspace";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ALL_PROFILES } from "../lib/search-schema";
import { sessionMiddleware } from "../session-fn";

const ListChannelsInput = z.object({
	profile: z.union([z.literal(ALL_PROFILES), z.uuid()]).optional(),
});

export type ChannelCardData = {
	id: string;
	profileId: string;
	platform: PlatformId;
	handle: string;
	status: ChannelRef["status"];
};

export type ConnectableProvider = {
	id: ProviderId;
	displayName: string;
	platforms: PlatformId[];
	configured: boolean;
};

/**
 * The basic data for the Channels page: the session workspace's channels (one profile or all) and
 * the providers this server knows. A profile id the workspace does not have gives no channels.
 */
export const listChannelsPage = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => ListChannelsInput.parse(data ?? {}))
	.handler(async ({ context, data }) => {
		const { workspaceId } = context.session;
		const wanted =
			data.profile && data.profile !== ALL_PROFILES ? data.profile : undefined;
		if (wanted) {
			const profiles = await listProfiles(workspaceId);
			if (!profiles.some((profile) => profile.id === wanted)) {
				return { channels: [], providers: [] };
			}
		}
		const channels = await listChannels(workspaceId, {
			...(wanted ? { profileId: wanted } : {}),
		});
		return {
			channels: channels.flatMap((channel): ChannelCardData[] =>
				channel.profileId
					? [
							{
								id: channel.id,
								profileId: channel.profileId,
								platform: channel.platform,
								handle: channel.handle,
								status: channel.status,
							},
						]
					: [],
			),
			providers: listProviders(env) satisfies ConnectableProvider[],
		};
	});
