import { AsyncLocalStorage } from "node:async_hooks";

const PUBLIC_LINK_PREFIX = "/files/public/";

/** The path for the log. A public link path holds the link id and `mac`, so only its prefix is logged. */
export function loggablePath(pathname: string): string {
	return pathname.startsWith(PUBLIC_LINK_PREFIX)
		? `${PUBLIC_LINK_PREFIX}[redacted]`
		: pathname;
}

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
				path: loggablePath(new URL(request.url).pathname),
				status,
				durationMs: Date.now() - startedAt,
			}),
		);
	}
}
