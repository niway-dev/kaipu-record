import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { SERVER_DISCOVERY_PATH } from "@kaipu/domain/schemas";
import { httpRouter } from "convex/server";

import { components } from "./_generated/api";
import { authComponent, createAuth } from "./auth";
import { apiV1, jsonNotFound } from "./lib/api/http";
import { discovery } from "./lib/discovery";
import { opsRoutes } from "./lib/opsRoutes";

const http = httpRouter();

// No `cors`: the web app and the API are one origin, and the desktop calls from its main process.
authComponent.registerRoutes(http, createAuth);

http.route({ path: SERVER_DISCOVERY_PATH, method: "GET", handler: discovery });

// The ops panel's lookups; an exact path wins over the `/ops/` prefix below.
for (const route of opsRoutes) http.route({ ...route, method: "POST" });

// An exact path wins over a prefix, and the longest prefix wins, so what the ops lookups,
// `/api/v1/`, discovery and the auth routes do not take is a JSON 404.
for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
  http.route({ pathPrefix: "/api/v1/", method, handler: apiV1 });
  for (const path of ["/api", "/ops"]) {
    http.route({ path, method, handler: jsonNotFound });
  }
  for (const pathPrefix of ["/api/", "/ops/", "/.well-known/"] as const) {
    http.route({ pathPrefix, method, handler: jsonNotFound });
  }
}

// Last: the web app, for every other GET. Server paths stay away from it through the routes
// above.
registerStaticRoutes(http, components.staticHosting);

export default http;
