---
title: Ops panel
description: How ops.kaipu.app shows niway-admin-kit's feature flags behind two independent proofs, and why no client reads them yet.
lastVerified: 2026-12-28
paths:
  - apps/ops
  - apps/server-hono/src/lib/operator.ts
  - apps/server-hono/src/lib/feature-registry.ts
  - apps/server-hono/src/lib/auth.ts
  - apps/server-hono/src/lib/features.test.ts
  - apps/server-hono/src/lib/operator.test.ts
  - packages/infra-auth/src/config/base-config.ts
  - packages/infra-db/src/schema/auth.ts
  - packages/infra-env/src/server.ts
  - .github/workflows/release-api.yml
  - .github/workflows/release-ops.yml
  - release-please-config.json
---

## What it does

`https://ops.kaipu.app` is Kaipu's operator panel. The `apps/ops` Worker (`kaipu-ops`) signs the
owner in with email and password and mounts the `features` add-on of `niway-admin-kit` 1.1.1 as an
`AdminPanel`, listing two flags: `synced-workspaces` and `workspace-directory`, both off by default.
**No client reads these flags yet:** the desktop still resolves its flags through PostHog with per-OS
defaults and a kill switch, so changing a switch affects nothing until a follow-up wires the desktop.
`apps/ops` replaces the deleted console prototype; it has no users table and no database access.

## How it works

1. `apps/ops` serves the panel on `ops.kaipu.app` (`workers_dev` and `preview_urls` off) and reaches the API through the `API_SERVICE` Service Binding. Its proxy allows only an exact list of routes and verbs: email sign-in, sign-out, session and the kit's `/api/auth/features/*` endpoints.
2. The page is not a guard: the API enforces two independent proofs on every admin request (`operatorAccess`, `mode: "all"`). First, the signed-in Better Auth user id must be in `CONSOLE_ADMIN_USER_IDS`. Second, the request must carry a Cloudflare Access token (`cf-access-jwt-assertion`) verified for `OPERATOR_ACCESS_EMAIL`.
3. `operatorAccess` verifies the Access token against `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` with the kit's Cloudflare Access adapter. The `Cf-Access-Authenticated-User-Email` header is never trusted; only the verified token's email counts.
4. `serverEnvSchema` declares `CONSOLE_ADMIN_USER_IDS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `OPERATOR_ACCESS_EMAIL` as optional strings. `parseOperatorConfig` lower-cases the Access values; missing, empty or malformed settings deny and never throw, so the API still boots.
5. `auth.ts` passes `operatorAccess(...)` as `features({ registry, access })`. `featureRegistry` declares the two flags with `default: false`, and `baseConfig` maps the kit's `featureState` and `featureGrant` models to the `feature_state` and `feature_grant` tables.
6. `release-api.yml` forwards the four API settings into its Worker secrets file, dropping empty values. `release-ops.yml` deploys ops from an `ops-v*` tag with an empty secrets file because ops reads no secrets; `release-please.yml` and the PR checks treat `apps/ops` as component `ops`.

## Modes & flags

- **`synced-workspaces`** and **`workspace-directory`**: the registry's only entries, both `default: false` on every OS. They are the `features` add-on's flags; the desktop does not read these API values yet.
- **Not built:** the desktop flag reader and the release-flag migration (the desktop keeps PostHog), and Labs. The [Console on admin-kit and Labs design](/specs/2026-11-05-console-on-admin-kit-and-labs-design/) records the pending parts.

## Contracts

- **Both proofs are required on every admin route**, including calls straight to the API's `workers.dev` host. Cloudflare Access in front of `ops.kaipu.app` alone protects nothing because the API is reachable elsewhere.
- **`CONSOLE_ADMIN_USER_IDS` is separate from `ADMIN_USER_IDS`** (desktop Admin mode); neither list grants the other's powers.
- **Missing, empty or malformed settings deny; they never throw.** The API boots and refuses.
- **`https://ops.kaipu.app` must be in `CORS_ORIGIN`** before ops sign-in works in production; otherwise it answers `403 INVALID_ORIGIN`.

## Decisions

- **Only the `features` add-on:** no waitlist, early access, users section or Labs. _Why:_ feature flags are what Kaipu needs first. _Rejected:_ installing the other admin-kit add-ons now. _Reopen when:_ one of those add-ons is planned as its own feature.
- **Both proofs on every admin route:** the API is also reachable on workers.dev. _Rejected:_ Access alone or the user-id allowlist alone. _Reopen when:_ the API is no longer reachable outside the Access-protected host.
- **`CONSOLE_ADMIN_USER_IDS` stays separate from `ADMIN_USER_IDS`:** the two grant different powers (ops panel versus desktop Admin mode). _Rejected:_ reusing the desktop allowlist. _Reopen when:_ the same people intentionally hold both powers.
- **The console prototype becomes `apps/ops`** (Worker `kaipu-ops`, release component `ops`, tag `ops-v*`): the console was never deployed, so the rename costs nothing. _Rejected:_ keeping the console name or running both. _Reopen when:_ a second operator surface needs its own Worker.
- **The desktop does not read these flags in this plan:** PostHog has per-OS defaults and a kill switch that plain booleans would break. _Rejected:_ switching the desktop in this step. _Reopen when:_ the desktop follow-up replaces PostHog resolution with these flags.
- **Registry is `synced-workspaces` and `workspace-directory`, both `default: false`:** the two release flags that are off on every OS. _Rejected:_ defaulting either on. _Reopen when:_ either flag ships on by default.
- **The access object is built once in `operatorAccess` with `mode: "all"`:** the kit defaults to `any`, and separate literals could silently drop a proof. _Rejected:_ repeating the policy object at call sites. _Reopen when:_ the kit enforces `all` itself or stops taking an access object.
- **Missing, empty or malformed settings deny and never throw:** a bad value must not take down the API for every user. _Rejected:_ failing startup. _Reopen when:_ env is validated at deploy time.
- **Access values are lower-cased:** the kit compares issuer and audience exactly and Cloudflare issues them in lower case. _Rejected:_ storing as typed and comparing case-insensitively. _Reopen when:_ the adapter normalizes them itself.
- **Access identities are cached at module scope per team domain and AUD:** signing keys are reused across requests in an isolate. _Rejected:_ constructing an identity per request. _Reopen when:_ key rotation makes a long-lived cache unsafe or the adapter caches keys itself.
- **`Cf-Access-Authenticated-User-Email` is never read:** a caller can set that header; only the verified token's email counts. _Rejected:_ trusting the header Access proxies normally add. _Reopen when:_ requests are guaranteed to pass a proxy that strips caller copies and no token exists.
- **Adapter map keys are camelCase `featureState` and `featureGrant`:** the kit looks them up by model name; a missing key fails every auth request with `SCHEMA_MISMATCH`. _Rejected:_ `snake_case` keys or Drizzle table names. _Reopen when:_ the kit renames its models or allows overrides.

## Gotchas

- **Emptying a GitHub secret does not revoke a Worker value.** `--secrets-file` is additive and empty values are dropped; delete the secret on the Worker with `wrangler secret delete NAME`.
- **Forgetting one of the four settings denies everyone.** `serverEnvSchema` strips undeclared keys and both proofs need all of them; a missing production entry looks like a broken login.
- **Production needs both `feature_state` and `feature_grant` before `/features/*` works.** The API boots without them, but only `/features/*` fails until they exist.
- **The module-scope identity cache is shared across tests.** Stub the JWKS fetch before the first token check for a team-domain/AUD pair, or a later stub is not consulted.

**Owner runbook (agents do not run these):**

1. Cloudflare Access: create a self-hosted application for host `ops.kaipu.app` only (never `*.kaipu.app`), with a policy allowing only the owner's email. Copy its AUD tag.
2. GitHub `production` environment: add the `ops-v*` tag pattern to its deployment policy before the first ops release (today it allows only `main`, `desktop-v*`, `web-v*`, `api-v*`); add `CONSOLE_ADMIN_USER_IDS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `OPERATOR_ACCESS_EMAIL`; append `https://ops.kaipu.app` to `CORS_ORIGIN` or sign-in fails with invalid origin.
3. Infisical: tag `CONSOLE_ADMIN_USER_IDS` for `server-hono` and add the three Access values with the same tag (optional locally).
4. The owner's Kaipu account needs an email password: ops sign-in has no Google.
5. Confirm which database `packages/infra-db/.env` points to, then create the two tables in production.
6. Release order: tables, then API, then ops. API before tables only breaks `/features/*`; ops before API shows "No add-ons installed".
7. Check in production: the owner sees both flags; a private window is stopped by Access; an admin `/features/*` call straight to the API's workers.dev host without a token is refused.
