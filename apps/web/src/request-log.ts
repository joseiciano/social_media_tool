import { AsyncLocalStorage } from "node:async_hooks";

const requestIds = new AsyncLocalStorage<string>();

export function currentRequestId(): string | undefined {
	return requestIds.getStore();
}

export async function withRequestLog(
	request: Request,
	run: (requestId: string) => Promise<Response>,
): Promise<Response> {
	const requestId = crypto.randomUUID();
	const startedAt = Date.now();
	let status = 500;
	try {
		const response = await requestIds.run(requestId, () => run(requestId));
		status = response.status;
		const tagged = new Response(response.body, response);
		tagged.headers.set("x-request-id", requestId);
		return tagged;
	} finally {
		console.log(
			JSON.stringify({
				level: "info",
				msg: "request",
				requestId,
				method: request.method,
				path: new URL(request.url).pathname,
				status,
				durationMs: Date.now() - startedAt,
			}),
		);
	}
}
