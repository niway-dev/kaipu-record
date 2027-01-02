import betterAuth from "@convex-dev/better-auth/convex.config";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import { defineApp } from "convex/server";
import adminKit from "niway-admin-kit-convex/convex.config";

const app = defineApp();
app.use(betterAuth);
// No `httpPrefix`: convex/http.ts keeps the routes and serves the web app last.
app.use(staticHosting);
app.use(adminKit);

export default app;
