---
title: Ops panel feature flags
description: How the API serves admin-kit feature flags behind two independent proofs, and why no client reads them yet.
lastVerified: 2026-12-28
paths:
  - apps/server-hono/src/lib/operator.ts
  - apps/server-hono/src/lib/feature-registry.ts
  - apps/server-hono/src/lib/auth.ts
  - apps/server-hono/src/lib/features.test.ts
  - apps/server-hono/src/lib/operator.test.ts
  - apps/server-hono/.env.example
  - packages/infra-auth/src/config/base-config.ts
  - packages/infra-db/src/schema/auth.ts
  - packages/infra-env/src/server.ts
  - .github/workflows/release-api.yml
---

## What it does

The API mounts `niway-admin-kit`'s `features` add-on at `/api/auth/features/*` with two flags,
`synced-workspaces` and `workspace-directory`, both off by default. Every admin route requires two
independent proofs: the signed-in Better Auth user id is in `CONSOLE_ADMIN_USER_IDS`, and the request
carries a verified Cloudflare Access token for `OPERATOR_ACCESS_EMAIL`. No client reads these flags
yet: the desktop still uses PostHog with per-OS defaults and a kill switch, so changing a flag
affects nothing until a follow-up wires the desktop. This branch adds only the API; `apps/console`
still exists and the `apps/ops` panel is not built here.

## How it works

1. `serverEnvSchema` adds optional strings `CONSOLE_ADMIN_USER_IDS`, `ACCESS_TEAM_DOMAIN`,
   `ACCESS_AUD` and `OPERATOR_ACCESS_EMAIL`. Missing, empty or malformed values deny; nothing throws
   and the API still boots.
2. `parseOperatorConfig` reads the comma-separated allowlist (trimmed, empty entries dropped) and
   validates the Access values: team domain, 64-hex AUD tag and a single email address.
3. `isOperator` checks the session user id against the allowlist. `hasOperatorAccess` verifies the
   `cf-access-jwt-assertion` token with the kit's Cloudflare Access adapter and compares the token
   email to the configured one.
4. `operatorAccess(config)` returns the whole `{ mode: "all", policies }` object. `auth.ts` and the
   tests call the same function.
5. `auth.ts` passes `operatorAccess(...)` as `features({ registry, access })`; `isAdmin` is not set.
   The registry declares `synced-workspaces` and `workspace-directory`, both `default: false`.
6. `featureStateTable` and `featureGrantTable` define `feature_state` and `feature_grant`, mapped in
   `baseConfig` under the keys `featureState` and `featureGrant`.
7. `release-api.yml` forwards the four settings into the Worker secrets file, dropping empty values.

## Decisions

- **Both proofs are required on every admin route:** the API is also reachable on its `workers.dev`
  host, so putting Cloudflare Access in front of the ops host alone protects nothing. _Rejected:_
  Access alone or the user-id allowlist alone. _Reopen when:_ the API is no longer reachable
  outside the Access-protected host.
- **The access object is built in one place, `operatorAccess`, with `mode: "all"`:** the kit
  defaults to `any`, and separate literals in runtime code and tests could silently drop a proof
  while the suite stays green. _Rejected:_ repeating `{ mode: "all", policies }` at each call site.
  _Reopen when:_ the kit stops accepting an access object or enforces `all` itself.
- **Missing, empty or malformed settings deny and never throw:** a bad value must not take down the
  API for every user. _Rejected:_ failing startup validation. _Reopen when:_ env is validated at
  deploy time instead of at runtime.
- **The Access team domain, AUD and email are lower-cased:** the kit compares issuer and audience
  exactly, and Cloudflare Access issues them in lower case. _Rejected:_ storing the values as typed
  and comparing case-insensitively. _Reopen when:_ the adapter normalizes them itself.
- **Access identities are cached at module scope, keyed by team domain and AUD:** the signing keys an
  identity fetched are reused across requests in the same isolate instead of fetched per request.
  _Rejected:_ constructing an identity per request. _Reopen when:_ key rotation makes a long-lived
  cache unsafe, or the adapter provides its own caching.
- **`Cf-Access-Authenticated-User-Email` is never read:** a caller that reaches the origin can set
  it; only the verified token's email counts. _Rejected:_ trusting the header that Access proxies
  normally add. _Reopen when:_ requests are guaranteed to pass a proxy that strips caller-supplied
  copies and no token is available.
- **`CONSOLE_ADMIN_USER_IDS` stays separate from `ADMIN_USER_IDS`:** the two grant different powers
  (ops panel versus desktop Admin mode), and one must not grant the other. _Rejected:_ reusing the
  desktop Admin allowlist. _Reopen when:_ the same people intentionally hold both powers.
- **No client reads the flags yet; the desktop keeps using PostHog:** PostHog has per-OS defaults and
  a kill switch that plain booleans would break. _Rejected:_ switching the desktop in this step.
  _Reopen when:_ the desktop follow-up replaces PostHog resolution with these flags.
- **Adapter map keys are camelCase `featureState` and `featureGrant`:** the plugin looks them up by
  its model names; a missing key fails every auth request with `SCHEMA_MISMATCH`, not only features.
  _Rejected:_ snake*case keys or relying on the Drizzle table names. \_Reopen when:* the kit renames
  its models or supports explicit key overrides.

## Gotchas

- **Emptying a GitHub secret does not revoke a Worker value.** The secrets file is additive and empty
  values are dropped; to revoke one, delete it on the Worker with `wrangler secret delete NAME`.
- **Forgetting one of the four settings denies everyone.** `serverEnvSchema` strips undeclared keys
  and the operators require all four values, so a missing production environment entry looks like a
  broken login.
- **Production needs both tables before `/features/*` works.** The API boots without them, but only
  `/features/*` fails until `feature_state` and `feature_grant` exist.
- **The module-scope identity cache is shared across tests.** Stub the JWKS fetch before the first
  token check for a team domain and AUD pair, or a later stub will not be consulted.
