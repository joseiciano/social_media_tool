import { env, waitUntil } from "cloudflare:workers";
import { withRequestDb } from "@app/db";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { withRequestLog } from "./request-log";

export default createServerEntry({
	fetch(request, opts) {
		return withRequestLog(request, () =>
			withRequestDb(
				{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
				waitUntil,
				async () => handler.fetch(request, opts),
			),
		);
	},
});
