import { z } from "zod";

/** What the tool stores for one connected LinkedIn profile: the access token (about 500 characters; 1,000 allowed). Never logged. */
export const LinkedinSecret = z.object({
	accessToken: z.string().min(1).max(1000),
});
export type LinkedinSecret = z.infer<typeof LinkedinSecret>;
