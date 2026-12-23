import { z } from "zod";
import type { AdapterCtx, Cred } from "../../contract/types";
import { PermanentError } from "../../errors";
import { callBuffer } from "./buffer-api";
import { requireOrganization } from "./channels";
import type { BufferSecret } from "./secret";

export const PLAN_LIMITS_QUERY = `query PlanLimits {
  account {
    organizations {
      id
      limits {
        channels
      }
    }
  }
}`;

export const PlanLimitsData = z.object({
	account: z.object({
		organizations: z.array(
			z.object({
				id: z.string().min(1),
				limits: z
					.object({ channels: z.number().int().nonnegative() })
					.nullish(),
			}),
		),
	}),
});

/** The channel limit of the chosen organization's plan. One Buffer call. */
export async function planLimits(
	ctx: AdapterCtx,
	cred: Cred<BufferSecret>,
): Promise<{ channels: number }> {
	const organizationId = requireOrganization(cred.secret);
	const data = await callBuffer(
		ctx,
		{
			accessToken: cred.secret.accessToken,
			query: PLAN_LIMITS_QUERY,
			operation: "PlanLimits",
		},
		PlanLimitsData,
	);
	const channels = data.account.organizations.find(
		(entry) => entry.id === organizationId,
	)?.limits?.channels;
	if (channels === undefined) {
		throw new PermanentError({
			message: "Buffer gave no channel limit for the chosen organization.",
			userMessage: "Buffer did not tell us your plan's channel limit.",
		});
	}
	return { channels };
}
