import { z } from "zod";

/** What a Buffer to API Save keeps on the `oauth_attempt` until the sign-in returns. No tokens. */
export const StagedSwitch = z
	.object({ profileId: z.uuid().optional() })
	.strict();
export type StagedSwitch = z.infer<typeof StagedSwitch>;
