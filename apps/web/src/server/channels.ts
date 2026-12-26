import { env } from "cloudflare:workers";
import {
	ChannelNotFoundError,
	ChooseAccountsInput,
	chooseAccounts as chooseAccountsFor,
	chooseOrganization,
	DisconnectChannelInput,
	disconnectChannel as disconnectChannelFor,
	findBufferMatches,
	findConnectedAccounts,
	GetBufferChannelsInput,
	getBufferChannels as getBufferChannelsFor,
	getChoice,
	InvalidChoiceSelectionError,
	UpdateChannelInput,
	updateChannel as updateChannelFor,
} from "@app/connections";
import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { z } from "zod";
import { buildChannelsPage } from "../channels-page";
import { choiceErrorResponse } from "../choice-errors";
import { keyRingFor } from "../connect-handlers";
import { ALL_PROFILES } from "../lib/search-schema";
import { sessionMiddleware } from "../session-fn";
import { WRONG_ACCOUNT_COOKIE } from "../wrong-account-cookie";

export type {
	BufferUsage,
	ChannelCardData,
	ChannelsPageData,
	ConnectableProvider,
	PickerCandidate,
	PickerData,
} from "../channels-page";

const HandleText = z.string().min(1).max(100);

const BufferChannelsInput = GetBufferChannelsInput.extend({
	/** With a channel: only the Buffer channels of the same platform account as this channel. */
	channelId: z.uuid().optional(),
});

const ListChannelsInput = z.object({
	profile: z.union([z.literal(ALL_PROFILES), z.uuid()]).optional(),
	choice: z.uuid().optional(),
	/** True when the address says `result=wrong_account`: only then is the handle cookie read and cleared. */
	wrongAccount: z.boolean().optional(),
});

/** The Channels page data for the session workspace. Takes no workspace id. */
export const listChannelsPage = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => ListChannelsInput.parse(data ?? {}))
	.handler(({ context, data }) => {
		const signedInAs = data.wrongAccount ? takeSignedInAs() : null;
		return buildChannelsPage({
			env,
			workspaceId: context.session.workspaceId,
			profile: data.profile,
			userId: context.session.userId,
			choice: data.choice,
			signedInAs,
		});
	});

/** Reads the handle a wrong-account reconnect left in a cookie and clears the cookie, so it shows once. */
function takeSignedInAs(): string | null {
	const raw = getCookie(WRONG_ACCOUNT_COOKIE);
	if (!raw) return null;
	deleteCookie(WRONG_ACCOUNT_COOKIE, { path: "/" });
	return HandleText.safeParse(raw).data ?? null;
}

/**
 * Add the chosen accounts of a sign-in to the profile stored in the choice. Takes no workspace id
 * and no profile id: the session, the choice and its stored candidates decide. When the choice
 * lists Buffer organizations, the one id is the organization: the answer is `next`, the new choice
 * with that organization's channels (or null with a result `code` when none can be shown).
 */
export const chooseAccounts = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = ChooseAccountsInput.safeParse(data);
		if (parsed.success) return parsed.data;
		throw choiceErrorResponse(new InvalidChoiceSelectionError());
	})
	.handler(async ({ context, data }) => {
		const { workspaceId, userId } = context.session;
		try {
			const choice = await getChoice(workspaceId, userId, data.choiceId);
			if (
				choice &&
				choice.candidates.length > 0 &&
				choice.candidates.every((candidate) => candidate.platform === null)
			) {
				const [organizationId] = data.vendorChannelIds;
				if (data.vendorChannelIds.length !== 1 || !organizationId) {
					throw new InvalidChoiceSelectionError();
				}
				const picked = await chooseOrganization({
					deps: {
						env,
						keyRing: await keyRingFor(env),
						requestId: crypto.randomUUID(),
					},
					workspaceId,
					userId,
					choiceId: data.choiceId,
					organizationId,
				});
				return {
					created: 0,
					next: picked.choiceId,
					code: picked.code,
				};
			}
			const channels = await chooseAccountsFor({
				workspaceId,
				userId,
				choiceId: data.choiceId,
				vendorChannelIds: data.vendorChannelIds,
				requestId: crypto.randomUUID(),
			});
			return { created: channels.length, next: null, code: null };
		} catch (error) {
			const response = choiceErrorResponse(error);
			if (response) throw response;
			throw error;
		}
	});

export type BufferChannelOption = {
	vendorChannelId: string;
	handle: string;
	displayName: string;
	/** True when the workspace already has a channel for this account. */
	connected: boolean;
};

/**
 * The active Buffer credential's channels for one platform. Takes no workspace id: the session
 * decides. `null` when the workspace has no active Buffer credential. Holds no token.
 */
export const getBufferChannels = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => BufferChannelsInput.parse(data))
	.handler(async ({ context, data }) => {
		const { workspaceId } = context.session;
		if (data.channelId) {
			// Only the Buffer channels that name this channel's own platform account: matched by account id, never by handle.
			const matches = await findBufferMatches(
				{
					env,
					keyRing: await keyRingFor(env),
					requestId: crypto.randomUUID(),
				},
				workspaceId,
				data.channelId,
			).catch((error: unknown) => {
				const response = choiceErrorResponse(error);
				if (response) throw response;
				throw error;
			});
			if (!matches) return null;
			return {
				channels: matches.map(
					(match): BufferChannelOption => ({ ...match, connected: false }),
				),
			};
		}
		const listed = await getBufferChannelsFor(
			{
				env,
				keyRing: await keyRingFor(env),
				requestId: crypto.randomUUID(),
			},
			workspaceId,
			data.platform,
		);
		if (!listed) return null;
		const connected = new Set(
			(
				await findConnectedAccounts(
					workspaceId,
					data.platform,
					listed.accounts.map((account) => account.externalAccountId),
				)
			).map((item) => item.externalAccountId),
		);
		return {
			channels: listed.accounts.flatMap((account): BufferChannelOption[] =>
				account.platform === null
					? []
					: [
							{
								vendorChannelId: account.vendorChannelId,
								handle: account.handle,
								displayName: account.displayName,
								connected: connected.has(account.externalAccountId),
							},
						],
			),
		};
	});

/**
 * Remove one channel of the session workspace and start the release of its credential. Takes no
 * workspace id: the session decides, and a channel of another workspace is a 404.
 */
export const disconnectChannel = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = DisconnectChannelInput.safeParse(data);
		if (parsed.success) return parsed.data;
		throw choiceErrorResponse(new ChannelNotFoundError());
	})
	.handler(async ({ context, data }) => {
		try {
			await disconnectChannelFor({
				workspaceId: context.session.workspaceId,
				channelId: data.channelId,
				requestId: crypto.randomUUID(),
			});
			return { disconnected: true as const };
		} catch (error) {
			const response = choiceErrorResponse(error);
			if (response) throw response;
			throw error;
		}
	});

/**
 * Apply staged changes to one channel of the session workspace. Takes no workspace id: the session
 * decides, and a channel or profile of another workspace is a 404.
 */
export const updateChannel = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = UpdateChannelInput.safeParse(data);
		if (parsed.success) return parsed.data;
		throw choiceErrorResponse(new ChannelNotFoundError());
	})
	.handler(async ({ context, data }) => {
		try {
			return await updateChannelFor({
				workspaceId: context.session.workspaceId,
				channelId: data.channelId,
				profileId: data.profileId,
				publishVia: data.publishVia,
				bufferChannelId: data.bufferChannelId,
				deps: {
					env,
					keyRing: await keyRingFor(env),
					requestId: crypto.randomUUID(),
				},
				requestId: crypto.randomUUID(),
			});
		} catch (error) {
			const response = choiceErrorResponse(error);
			if (response) throw response;
			throw error;
		}
	});
