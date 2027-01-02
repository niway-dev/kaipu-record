import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { SERVER_DISCOVERY_PATH } from "@kaipu/domain/schemas";
import { httpRouter } from "convex/server";
import { roleAdminCheck } from "niway-admin-kit";
import { featuresDefinition } from "niway-admin-kit/features/definition";
import {
  convexHost,
  createConvexComponentStore,
  mountConvexHttpRoutes,
} from "niway-admin-kit-convex";

import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { authComponent, createAuth } from "./auth";
import { identity, type AdminKitCtx } from "./identity";
import { apiV1, jsonNotFound } from "./lib/api/http";
import { discovery } from "./lib/discovery";
import { getAdminKitSecret, getOpsSecret } from "./lib/env";
import { featureRegistry } from "./lib/featureRegistry";
import { opsRoutes } from "./lib/opsRoutes";

const http = httpRouter();

// No `cors`: the web app and the API are one origin, and the desktop calls from its main process.
authComponent.registerRoutes(http, createAuth);

http.route({ path: SERVER_DISCOVERY_PATH, method: "GET", handler: discovery });

// Admin Kit routes under `/api/admin-kit/*`. Tokens and the signing secret are read per request,
// so a fresh deployment with no token still loads this router. Every features route is mounted;
// the user routes need a person, which the identity never resolves from a session, and the
// operator routes need an admin token.
const adminKitHost = convexHost<AdminKitCtx>({
  store: createConvexComponentStore<AdminKitCtx>(components.adminKit),
  identity,
  secret: () => getAdminKitSecret() ?? getOpsSecret() ?? "",
});
mountConvexHttpRoutes(http, {
  addons: [featuresDefinition({ host: adminKitHost, registry: featureRegistry })],
  runtime: {
    identity: adminKitHost,
    admin: roleAdminCheck(),
    request: adminKitHost.request,
    logger: adminKitHost.logger,
  },
  httpAction,
});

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
