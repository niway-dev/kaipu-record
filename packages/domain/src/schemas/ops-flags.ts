import { z } from "zod";

/** What the ops panel decided for one flag and one caller. No entry means ops does not decide. */
export const opsFlagDecisionSchema = z.enum(["on", "off"]);

export const opsFlagDecisionsSchema = z.record(z.string(), opsFlagDecisionSchema);

/**
 * `GET /api/v1/flags`. `available: true` when the switches were read from Convex; a flag missing
 * means ops leaves that flag undecided. `available: false` means the read or session lookup failed,
 * so a client keeps the last answer it has. `off` is always for everyone; `on` can be for the
 * signed-in caller alone.
 */
export const opsFlagsSchema = z.object({
  available: z.boolean(),
  flags: opsFlagDecisionsSchema,
});

export type OpsFlagDecision = z.infer<typeof opsFlagDecisionSchema>;
export type OpsFlagDecisions = z.infer<typeof opsFlagDecisionsSchema>;
export type OpsFlags = z.infer<typeof opsFlagsSchema>;
