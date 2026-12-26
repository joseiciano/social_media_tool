import { z } from "zod";

/** What the tool stores for one connected X account. Never logged. */
export const XSecret = z.object({
	accessToken: z.string().min(1),
	refreshToken: z.string().min(1),
	username: z.string().min(1),
	name: z.string().min(1),
});
export type XSecret = z.infer<typeof XSecret>;
