import {
	CreateProfileInput,
	createProfile as createProfileFor,
	InvalidProfileNameError,
	listProfiles as listProfilesFor,
} from "@app/workspace";
import { createServerFn } from "@tanstack/react-start";
import { profileErrorResponse, withProfileErrors } from "../profile-errors";
import { sessionMiddleware } from "../session-fn";

/** The session workspace's profiles in creation order. */
export const listProfiles = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.handler(({ context }) => listProfilesFor(context.session.workspaceId));

/** Create a profile in the session workspace. Server function only; connections-core builds the form. */
export const createProfile = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = CreateProfileInput.safeParse(data);
		if (parsed.success) return parsed.data;
		throw profileErrorResponse(new InvalidProfileNameError());
	})
	.handler(({ context, data }) =>
		withProfileErrors(() =>
			createProfileFor(context.session.workspaceId, data),
		),
	);
