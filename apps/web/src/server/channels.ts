import { env } from "cloudflare:workers";
import {
	ChooseAccountsInput,
	chooseAccounts as chooseAccountsFor,
	InvalidChoiceSelectionError,
} from "@app/connections";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { buildChannelsPage } from "../channels-page";
import { choiceErrorResponse } from "../choice-errors";
import { ALL_PROFILES } from "../lib/search-schema";
import { sessionMiddleware } from "../session-fn";

export type {
	BufferUsage,
	ChannelCardData,
	ChannelsPageData,
	ConnectableProvider,
	PickerCandidate,
	PickerData,
} from "../channels-page";

const ListChannelsInput = z.object({
	profile: z.union([z.literal(ALL_PROFILES), z.uuid()]).optional(),
	choice: z.uuid().optional(),
});

/** The Channels page data for the session workspace. Takes no workspace id. */
export const listChannelsPage = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => ListChannelsInput.parse(data ?? {}))
	.handler(({ context, data }) =>
		buildChannelsPage({
			env,
			workspaceId: context.session.workspaceId,
			profile: data.profile,
			userId: context.session.userId,
			choice: data.choice,
		}),
	);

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
