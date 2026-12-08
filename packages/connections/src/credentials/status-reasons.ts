import { z } from "zod";

/** The only phrases stored in `provider_credential.status_reason`. The banner may show them as they are. */
export const STATUS_REASONS = ["sign-in expired", "access removed"] as const;

export const StatusReason = z.enum(STATUS_REASONS);
export type StatusReason = z.infer<typeof StatusReason>;
