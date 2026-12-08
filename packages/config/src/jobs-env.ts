import { z } from "zod";
import { kvBinding, optionalVar, r2Binding, secret } from "./bindings";

/** Add each new binding or secret of the Jobs Worker here. */
export const jobsEnvSchema = z.object({
	DATABASE_URL: secret(),
	DEV_ROUTES: optionalVar(),
	DB_WS_PROXY: optionalVar(),
	MEDIA: r2Binding(),
	HEARTBEAT_KV: kvBinding(),
});
