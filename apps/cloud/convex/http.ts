import { SERVER_DISCOVERY_PATH } from "@kaipu/domain/schemas";
import { httpRouter } from "convex/server";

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

// The longest prefix wins, so what `/api/v1/` and the auth routes do not take is a JSON 404.
for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
  http.route({ pathPrefix: "/api/v1/", method, handler: apiV1 });
  http.route({ pathPrefix: "/api/", method, handler: jsonNotFound });
  http.route({ pathPrefix: "/ops/", method, handler: jsonNotFound });
}

export default http;
