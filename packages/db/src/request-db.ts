import { createDbScope, endDbScope, runInDbScope } from "./get-db";
import type { DbConfig } from "./neon-config";

/**
 * Run a request handler with a request-scoped pool. The pool ends after the
 * response body is fully sent (or the client cancels), or at once when the
 * response has no body.
 */
export async function withRequestDb(
	config: DbConfig,
	waitUntil: (promise: Promise<unknown>) => void,
	handler: () => Promise<Response>,
): Promise<Response> {
	const scope = createDbScope(config);
	let response: Response;
	try {
		response = await runInDbScope(scope, handler);
	} catch (error) {
		await endDbScope(scope);
		throw error;
	}
	if (!response.body) {
		await endDbScope(scope);
		return response;
	}
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	waitUntil(
		response.body
			.pipeTo(writable)
			.catch(() => undefined)
			.finally(() => endDbScope(scope)),
	);
	return new Response(readable, response);
}
