/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as lib_accountLinking from "../lib/accountLinking.js";
import type * as lib_authRateLimit from "../lib/authRateLimit.js";
import type * as lib_bearer from "../lib/bearer.js";
import type * as lib_csrf from "../lib/csrf.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_events from "../lib/events.js";
import type * as lib_hash from "../lib/hash.js";
import type * as lib_notFound from "../lib/notFound.js";
import type * as lib_signupGate from "../lib/signupGate.js";
import type * as maintenance from "../maintenance.js";
import type * as rateLimits from "../rateLimits.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  crons: typeof crons;
  http: typeof http;
  "lib/accountLinking": typeof lib_accountLinking;
  "lib/authRateLimit": typeof lib_authRateLimit;
  "lib/bearer": typeof lib_bearer;
  "lib/csrf": typeof lib_csrf;
  "lib/email": typeof lib_email;
  "lib/env": typeof lib_env;
  "lib/events": typeof lib_events;
  "lib/hash": typeof lib_hash;
  "lib/notFound": typeof lib_notFound;
  "lib/signupGate": typeof lib_signupGate;
  maintenance: typeof maintenance;
  rateLimits: typeof rateLimits;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
};
