import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpRouter } from "convex/server";

import { components } from "./_generated/api";
import { authComponent, createAuth } from "./auth";
import { registerNotFoundRoutes } from "./lib/notFound";

const http = httpRouter();

// No `cors`: the web app and the API are one origin, and the desktop calls from its main process.
authComponent.registerRoutes(http, createAuth);
// Add server routes above these two: the first keeps unknown server paths away from the web app.
registerNotFoundRoutes(http);
// Last: the web app, for every other GET.
registerStaticRoutes(http, components.staticHosting);

export default http;
