import type { Pool } from "@neondatabase/serverless";
import type { Auth } from "./auth";
import { UnauthenticatedError } from "./unauthenticated-error";

/** The session contract every server function relies on. */
export type AppSession = {
	userId: string;
	workspaceId: string;
	email: string;
};

/**
 * Resolve the signed-in user and their workspace from request headers,
 * or reject with UnauthenticatedError (no cookie, expired session, deleted user).
 */
export async function requireSessionFor(input: {
	auth: Auth;
	pool: Pool;
	headers: Headers;
}): Promise<AppSession> {
	const session = await input.auth.api.getSession({ headers: input.headers });
	if (!session) throw new UnauthenticatedError();
	const result = await input.pool.query(
		`SELECT id FROM workspace WHERE owner_user_id = $1`,
		[session.user.id],
	);
	const workspaceId = result.rows[0]?.id;
	if (typeof workspaceId !== "string") throw new UnauthenticatedError();
	return {
		userId: session.user.id,
		workspaceId,
		email: session.user.email,
	};
}
