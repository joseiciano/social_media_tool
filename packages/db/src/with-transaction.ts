import { getDb } from "./get-db";

export type Tx = {
	query<R extends Record<string, unknown> = Record<string, unknown>>(
		text: string,
		params?: unknown[],
	): Promise<{ rows: R[]; rowCount: number | null }>;
};

/**
 * BEGIN, fn(tx), COMMIT; ROLLBACK on any thrown error.
 * Inside fn, send every query through tx. Never call getDb() or auth.api.
 * A connection whose BEGIN, COMMIT or ROLLBACK failed is destroyed, not returned to the pool.
 */
export async function withTransaction<T>(
	fn: (tx: Tx) => Promise<T>,
): Promise<T> {
	const client = await getDb().connect();
	let destroy = false;
	try {
		try {
			await client.query("BEGIN");
		} catch (error) {
			destroy = true;
			throw error;
		}
		const tx: Tx = { query: (text, params) => client.query(text, params) };
		let result: T;
		try {
			result = await fn(tx);
		} catch (error) {
			try {
				await client.query("ROLLBACK");
			} catch (rollbackError) {
				destroy = true;
				console.error(
					JSON.stringify({
						level: "error",
						msg: "db_rollback_failed",
						error:
							rollbackError instanceof Error
								? rollbackError.message
								: String(rollbackError),
					}),
				);
			}
			throw error;
		}
		try {
			await client.query("COMMIT");
		} catch (error) {
			destroy = true;
			throw error;
		}
		return result;
	} finally {
		client.release(destroy);
	}
}
