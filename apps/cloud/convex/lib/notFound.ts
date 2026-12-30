/**
 * JSON 404 for unknown paths under the server's own prefixes. Without it the web app's fallback
 * would answer them with HTML and status 200. Longer and exact routes still win.
 */
import type { HttpRouter } from "convex/server";

import { httpAction } from "../_generated/server";

export const SERVER_PREFIXES = ["/api/", "/ops/"] as const;

const notFound = httpAction(async () => Response.json({ error: "not_found" }, { status: 404 }));

export function registerNotFoundRoutes(http: HttpRouter): void {
  for (const pathPrefix of SERVER_PREFIXES) {
    http.route({ pathPrefix, method: "GET", handler: notFound });
  }
}
