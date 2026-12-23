import { z } from "zod";

/** What the tool stores for one Buffer sign-in. Never logged. `organizationId` is set once the organization is known. */
export const BufferSecret = z.object({
	accessToken: z.string().min(1),
	refreshToken: z.string().min(1),
	organizationId: z.string().min(1).optional(),
});
export type BufferSecret = z.infer<typeof BufferSecret>;
