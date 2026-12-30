/**
 * `GET /.well-known/kaipu.json`: what a server offers, readable before anyone signs in. Unknown
 * fields are ignored, so a newer server does not break an older app.
 */
import { z } from "zod";

export const SERVER_DISCOVERY_PATH = "/.well-known/kaipu.json";

/** Changes only on a breaking change of the discovery document or of `/api/v1`. */
export const SERVER_PROTOCOL_VERSION = 1;

export const serverDiscoverySchema = z.object({
  product: z.literal("kaipu"),
  protocolVersion: z.number().int().positive(),
  /** What the operator calls this server. */
  name: z.string().min(1),
  /** The origin of its web app, without a trailing slash. */
  webUrl: z.url(),
  authMethods: z.object({
    emailPassword: z.boolean(),
    google: z.boolean(),
    passwordReset: z.boolean(),
  }),
  /** Who may create an account: only listed addresses, or anyone. */
  signup: z.enum(["allowlist", "open"]),
  capabilities: z.object({
    cloudUploads: z.boolean(),
    workspaceDirectory: z.boolean(),
  }),
});
export type ServerDiscovery = z.infer<typeof serverDiscoverySchema>;
