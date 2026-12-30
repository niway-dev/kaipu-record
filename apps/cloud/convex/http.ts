import { httpRouter } from "convex/server";

import { authComponent, createAuth } from "./auth";

const http = httpRouter();

// No `cors`: the web app and the API are one origin, and the desktop calls from its main process.
authComponent.registerRoutes(http, createAuth);

export default http;
