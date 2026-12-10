import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";

export type LegalInfo = { operatorName: string; contactEmail: string };

/** The operator name and contact email of this deployment. Both are required Worker variables. */
export const getLegalInfo = createServerFn({ method: "GET" }).handler(
	(): LegalInfo => ({
		operatorName: env.LEGAL_OPERATOR_NAME,
		contactEmail: env.LEGAL_CONTACT_EMAIL,
	}),
);
