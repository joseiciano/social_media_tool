import { env } from "cloudflare:workers";
import {
	ChannelNotFoundError,
	ChooseAccountsInput,
	chooseAccounts as chooseAccountsFor,
	DisconnectChannelInput,
	disconnectChannel as disconnectChannelFor,
	InvalidChoiceSelectionError,
	UpdateChannelInput,
	updateChannel as updateChannelFor,
} from "@app/connections";
import { createServerFn } from "@tanstack/react-start";
import { deleteCookie, getCookie } from "@tanstack/react-start/server";
import { z } from "zod";
import { buildChannelsPage } from "../channels-page";
import { choiceErrorResponse } from "../choice-errors";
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
 * and no profile id: the session, the choice and its stored candidates decide.
 */
export const chooseAccounts = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = ChooseAccountsInput.safeParse(data);
		if (parsed.success) return parsed.data;
		throw choiceErrorResponse(new InvalidChoiceSelectionError());
	})
	.handler(async ({ context, data }) => {
		try {
			const channels = await chooseAccountsFor({
				workspaceId: context.session.workspaceId,
				userId: context.session.userId,
				choiceId: data.choiceId,
				vendorChannelIds: data.vendorChannelIds,
				requestId: crypto.randomUUID(),
			});
			return { created: channels.length };
		} catch (error) {
			const response = choiceErrorResponse(error);
			if (response) throw response;
			throw error;
		}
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
				requestId: crypto.randomUUID(),
			});
		} catch (error) {
			const response = choiceErrorResponse(error);
			if (response) throw response;
			throw error;
		}
	});
