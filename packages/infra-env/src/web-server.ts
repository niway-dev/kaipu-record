import { z } from "zod";

// The website never runs Better Auth and has no database: it passes account requests to
// Kaipu Cloud (the Convex deployment in apps/cloud). CORS_ORIGIN / BETTER_AUTH_* live on the
// server schema and on the Convex deployment, not here.
export const webServerEnvSchema = z.object({
  /** The Convex deployment's HTTP actions address (`…convex.site`). */
  KAIPU_API_URL: z.url(),
  /**
   * Shared with the Convex deployment (`WEB_PROXY_SECRET` there, at least 32 characters): with it
   * the deployment believes the visitor address the Worker sends. Without it, no address is sent.
   */
  WEB_PROXY_SECRET: z.string().optional(),
});
