import type { Pool } from "@neondatabase/serverless";
import { APIError } from "better-auth";

export const ACCOUNT_DELETION_PENDING_CODE = "ACCOUNT_DELETION_PENDING";
export const ACCOUNT_DELETION_PENDING_MESSAGE =
	"This account is being deleted.";

/**
 * `databaseHooks.session.create.before`: no session while the user's workspace has a pending deletion.
 * `pool` is the request's `getDb()` pool: the query takes its own connection outside Better Auth's
 * transaction, so it sees only committed rows. A missing workspace row means "not blocked":
 * during sign-up the new workspace is not committed yet.
 * It takes the pool instead of importing `getDb`, because the sign-in pages import this package in the browser
 * and `@app/db` cannot load there.
 */
export function createSignInBlock(pool: Pool) {
	return async (session: { userId: string }): Promise<void> => {
		const result = await pool.query(
			"SELECT 1 FROM workspace WHERE owner_user_id = $1 AND deletion_requested_at IS NOT NULL",
			[session.userId],
		);
		if (result.rows.length === 0) return;
		throw APIError.from("FORBIDDEN", {
			message: ACCOUNT_DELETION_PENDING_MESSAGE,
			code: ACCOUNT_DELETION_PENDING_CODE,
		});
	};
}
