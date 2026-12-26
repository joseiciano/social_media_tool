import { env } from "cloudflare:workers";
import { selectMailTransport } from "@app/mail";
import { createServerFn } from "@tanstack/react-start";

/** True when a mail transport exists, so password reset works. Read by the sign-in and reset pages. */
export const getResetEnabled = createServerFn({ method: "GET" }).handler(
	() => selectMailTransport(env) !== undefined,
);
