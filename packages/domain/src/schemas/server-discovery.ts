import { z } from "zod";

/**
 * `GET /.well-known/kaipu.json`: what a Kaipu server offers, readable before signing in. Unknown
 * fields are dropped, so a newer server does not break an older client. `protocolVersion` changes
 * only on a breaking change.
 */
export const serverDiscoverySchema = z.object({
  product: z.literal("kaipu"),
  protocolVersion: z.literal(1),
  name: z.string(),
  webUrl: z.url(),
  authMethods: z.object({
    emailPassword: z.boolean(),
    google: z.boolean(),
    passwordReset: z.boolean(),
  }),
  signup: z.enum(["allowlist", "open"]),
  capabilities: z.object({
    cloudUploads: z.boolean(),
    workspaceDirectory: z.boolean(),
  }),
});

export type ServerDiscovery = z.infer<typeof serverDiscoverySchema>;
