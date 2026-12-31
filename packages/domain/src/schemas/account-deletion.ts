import { z } from "zod";

/**
 * Account deletion state. `scheduled` means the owner asked for deletion and the account is
 * deactivated until `scheduledAt`, when it is deleted for good. Dates are ISO strings on the wire.
 */
export const accountDeletionStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("active") }),
  z.object({
    status: z.literal("scheduled"),
    requestedAt: z.iso.datetime(),
    scheduledAt: z.iso.datetime(),
  }),
]);
export type AccountDeletionStatus = z.infer<typeof accountDeletionStatusSchema>;
