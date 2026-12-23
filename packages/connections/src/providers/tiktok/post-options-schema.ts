import { z } from "zod";

export const TIKTOK_PRIVACY_VALUES = [
	"PUBLIC_TO_EVERYONE",
	"MUTUAL_FOLLOW_FRIENDS",
	"FOLLOWER_OF_CREATOR",
	"SELF_ONLY",
] as const;

/** The options of one TikTok post. The creator's own offer and the audit state are checked at publish. */
export const TikTokPostOptions = z.object({
	privacy: z.enum(TIKTOK_PRIVACY_VALUES),
	allowComments: z.boolean().default(false),
	allowDuet: z.boolean().default(false),
	allowStitch: z.boolean().default(false),
	commercialContent: z.boolean().default(false),
	ownBrand: z.boolean().default(false),
	brandedContent: z.boolean().default(false),
});

export type TikTokPostOptions = z.infer<typeof TikTokPostOptions>;
