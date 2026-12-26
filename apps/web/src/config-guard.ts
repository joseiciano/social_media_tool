import { ConfigError, checkEnv, webEnvSchema } from "@app/config";

/** Returns a 500 naming the missing binding or secret, or null when env is complete. */
export function refuseIfMisconfigured(
	env: unknown,
	requestId: string,
): Response | null {
	try {
		checkEnv("web", webEnvSchema, env);
		return null;
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		console.error(
			JSON.stringify({
				level: "error",
				msg: "config_invalid",
				requestId,
				worker: "web",
				missing: error.missing,
			}),
		);
		return Response.json(
			{ error: { code: "config_invalid", message: error.message } },
			{ status: 500 },
		);
	}
}
