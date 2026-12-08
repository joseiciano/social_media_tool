import type { MailTransport } from "./mail-transport";
import { createStubTransport } from "./stub-transport";

/**
 * The transport for this Worker, or undefined when there is none.
 * Only `DEV_ROUTES=1` selects the stub. A deployed Worker has no transport
 * until a real one is added here, so password reset stays off.
 */
export function selectMailTransport(env: {
	DEV_ROUTES?: string | undefined;
}): MailTransport | undefined {
	return env.DEV_ROUTES === "1" ? createStubTransport() : undefined;
}
