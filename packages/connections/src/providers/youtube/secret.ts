import { z } from "zod";

/** What the tool stores for one connected YouTube channel. Never logged. */
export const YoutubeSecret = z.object({
	accessToken: z.string().min(1),
	refreshToken: z.string().min(1),
	channelId: z.string().min(1),
});
export type YoutubeSecret = z.infer<typeof YoutubeSecret>;
