import { z } from "zod";

/** What the tool stores for one connected TikTok account. Never logged. */
export const TikTokSecret = z.object({
	accessToken: z.string().min(1),
	refreshToken: z.string().min(1),
	openId: z.string().min(1),
	username: z.string().min(1),
	displayName: z.string().min(1),
});
export type TikTokSecret = z.infer<typeof TikTokSecret>;
