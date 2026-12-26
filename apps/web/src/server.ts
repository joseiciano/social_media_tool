import { env, waitUntil } from "cloudflare:workers";
import "@app/account-cleanups";
import "@app/channel-stats";
import "@app/scheduler/register-video-usage";
import { withRequestDb } from "@app/db";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { refuseIfMisconfigured } from "./config-guard";
import { withRequestLog } from "./request-log";

export default createServerEntry({
	fetch(request, opts) {
		return withRequestLog(request, async (requestId) => {
			const refusal = refuseIfMisconfigured(env, requestId);
			if (refusal) return refusal;
			return withRequestDb(
				{ connectionString: env.DATABASE_URL, wsProxy: env.DB_WS_PROXY },
				waitUntil,
				async () => handler.fetch(request, opts),
			);
		});
	},
});
