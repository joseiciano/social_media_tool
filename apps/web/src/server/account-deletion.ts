import {
	InvalidDeletionRequestError,
	summarizeAccountDeletion,
} from "@app/workspace";
import {
	RequestAccountDeletionInput,
	requestAccountDeletion as requestAccountDeletionFor,
} from "@app/workspace/request-account-deletion";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import {
	accountDeletionErrorResponse,
	withAccountDeletionErrors,
} from "../account-deletion-errors";
import { authForRequest } from "../auth-handler";
import { sessionMiddleware } from "../session-fn";

/**
 * Delete the signed-in user's account: checks the password and the typed email, marks the workspace,
 * starts the AccountDeletion Workflow and signs the user out everywhere. The workspace id comes only from the session.
 */
export const requestAccountDeletion = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = RequestAccountDeletionInput.safeParse(data);
		if (parsed.success) return parsed.data;
		throw accountDeletionErrorResponse(new InvalidDeletionRequestError());
	})
	.handler(({ context, data }) =>
		withAccountDeletionErrors(() =>
			requestAccountDeletionFor({
				auth: authForRequest(),
				session: context.session,
				headers: getRequest().headers,
				input: data,
			}),
		),
	);

/** The summary lines from every registered module for the session workspace. Lines with a count of 0 are never returned. */
export const getAccountDeletionSummary = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.handler(({ context }) =>
		summarizeAccountDeletion(context.session.workspaceId),
	);
