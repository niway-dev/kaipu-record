/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accessRules from "../accessRules.js";
import type * as accountDeletion from "../accountDeletion.js";
import type * as auth from "../auth.js";
import type * as cloud_access from "../cloud/access.js";
import type * as cloud_assets from "../cloud/assets.js";
import type * as cloud_operations from "../cloud/operations.js";
import type * as cloud_purge from "../cloud/purge.js";
import type * as cloud_sweeps from "../cloud/sweeps.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as identity from "../identity.js";
import type * as invitations from "../invitations.js";
import type * as lib_accountLinking from "../lib/accountLinking.js";
import type * as lib_api_account from "../lib/api/account.js";
import type * as lib_api_cloud from "../lib/api/cloud.js";
import type * as lib_api_context from "../lib/api/context.js";
import type * as lib_api_flags from "../lib/api/flags.js";
import type * as lib_api_http from "../lib/api/http.js";
import type * as lib_api_me from "../lib/api/me.js";
import type * as lib_api_workspaceDirectory from "../lib/api/workspaceDirectory.js";
import type * as lib_authRateLimit from "../lib/authRateLimit.js";
import type * as lib_bearer from "../lib/bearer.js";
import type * as lib_cloudAccessRepository from "../lib/cloudAccessRepository.js";
import type * as lib_cloudAssetRepository from "../lib/cloudAssetRepository.js";
import type * as lib_cloudPurgeRepository from "../lib/cloudPurgeRepository.js";
import type * as lib_csrf from "../lib/csrf.js";
import type * as lib_discovery from "../lib/discovery.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_entitlements from "../lib/entitlements.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_events from "../lib/events.js";
import type * as lib_featureRegistry from "../lib/featureRegistry.js";
import type * as lib_hash from "../lib/hash.js";
import type * as lib_opsFlags from "../lib/opsFlags.js";
import type * as lib_opsRoutes from "../lib/opsRoutes.js";
import type * as lib_people from "../lib/people.js";
import type * as lib_peopleDirectory from "../lib/peopleDirectory.js";
import type * as lib_personFacts from "../lib/personFacts.js";
import type * as lib_signupGate from "../lib/signupGate.js";
import type * as lib_storage from "../lib/storage.js";
import type * as lib_subscriptionRepository from "../lib/subscriptionRepository.js";
import type * as lib_subscriptionRows from "../lib/subscriptionRows.js";
import type * as lib_userDirectory from "../lib/userDirectory.js";
import type * as lib_workspaceDirectoryRepository from "../lib/workspaceDirectoryRepository.js";
import type * as maintenance from "../maintenance.js";
import type * as rateLimits from "../rateLimits.js";
import type * as subscriptions from "../subscriptions.js";
import type * as users from "../users.js";
import type * as workspaceDirectory from "../workspaceDirectory.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accessRules: typeof accessRules;
  accountDeletion: typeof accountDeletion;
  auth: typeof auth;
  "cloud/access": typeof cloud_access;
  "cloud/assets": typeof cloud_assets;
  "cloud/operations": typeof cloud_operations;
  "cloud/purge": typeof cloud_purge;
  "cloud/sweeps": typeof cloud_sweeps;
  crons: typeof crons;
  http: typeof http;
  identity: typeof identity;
  invitations: typeof invitations;
  "lib/accountLinking": typeof lib_accountLinking;
  "lib/api/account": typeof lib_api_account;
  "lib/api/cloud": typeof lib_api_cloud;
  "lib/api/context": typeof lib_api_context;
  "lib/api/flags": typeof lib_api_flags;
  "lib/api/http": typeof lib_api_http;
  "lib/api/me": typeof lib_api_me;
  "lib/api/workspaceDirectory": typeof lib_api_workspaceDirectory;
  "lib/authRateLimit": typeof lib_authRateLimit;
  "lib/bearer": typeof lib_bearer;
  "lib/cloudAccessRepository": typeof lib_cloudAccessRepository;
  "lib/cloudAssetRepository": typeof lib_cloudAssetRepository;
  "lib/cloudPurgeRepository": typeof lib_cloudPurgeRepository;
  "lib/csrf": typeof lib_csrf;
  "lib/discovery": typeof lib_discovery;
  "lib/email": typeof lib_email;
  "lib/entitlements": typeof lib_entitlements;
  "lib/env": typeof lib_env;
  "lib/events": typeof lib_events;
  "lib/featureRegistry": typeof lib_featureRegistry;
  "lib/hash": typeof lib_hash;
  "lib/opsFlags": typeof lib_opsFlags;
  "lib/opsRoutes": typeof lib_opsRoutes;
  "lib/people": typeof lib_people;
  "lib/peopleDirectory": typeof lib_peopleDirectory;
  "lib/personFacts": typeof lib_personFacts;
  "lib/signupGate": typeof lib_signupGate;
  "lib/storage": typeof lib_storage;
  "lib/subscriptionRepository": typeof lib_subscriptionRepository;
  "lib/subscriptionRows": typeof lib_subscriptionRows;
  "lib/userDirectory": typeof lib_userDirectory;
  "lib/workspaceDirectoryRepository": typeof lib_workspaceDirectoryRepository;
  maintenance: typeof maintenance;
  rateLimits: typeof rateLimits;
  subscriptions: typeof subscriptions;
  users: typeof users;
  workspaceDirectory: typeof workspaceDirectory;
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
  adminKit: import("niway-admin-kit-convex/_generated/component.js").ComponentApi<"adminKit">;
};
