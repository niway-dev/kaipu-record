import { z } from "zod";

/** What the ops panel decided for one flag, for everyone. No entry means ops does not decide. */
export const opsFlagDecisionSchema = z.enum(["on", "off"]);

export const opsFlagDecisionsSchema = z.record(z.string(), opsFlagDecisionSchema);

/**
 * `GET /api/v1/flags`. `available: false` means ops could not be read, so a client keeps the last
 * answer it has; `available: true` with a flag missing means ops leaves that flag undecided.
 */
export const opsFlagsSchema = z.object({
  available: z.boolean(),
  flags: opsFlagDecisionsSchema,
});

export type OpsFlagDecision = z.infer<typeof opsFlagDecisionSchema>;
export type OpsFlagDecisions = z.infer<typeof opsFlagDecisionsSchema>;
export type OpsFlags = z.infer<typeof opsFlagsSchema>;
