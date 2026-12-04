import { type AppSession, requireSessionFor } from "@app/auth";
import { getDb } from "@app/db";
import { getRequest } from "@tanstack/react-start/server";
import { authForRequest } from "./auth-handler";

/**
 * The session contract for server code: the signed-in user, their workspace and email,
 * or a rejection with UnauthenticatedError. Call it first in every server function.
 */
export function requireSession(): Promise<AppSession> {
	const request = getRequest();
	return requireSessionFor({
		auth: authForRequest(request),
		pool: getDb(),
		headers: request.headers,
	});
}
