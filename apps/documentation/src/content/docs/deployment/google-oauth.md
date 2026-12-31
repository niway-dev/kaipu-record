---
title: "Google OAuth setup"
description: How Google sign-in is wired, and how to create its OAuth clients and set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and BETTER_AUTH_URL.
lastVerified: 2026-12-30
paths:
  - apps/cloud/convex/auth.ts
  - apps/server-hono/src/lib/auth.ts
  - apps/server-hono/src/lib/social-providers.ts
  - packages/infra-env/src/server.ts
  - apps/web-hono/src/lib/cloud-proxy.ts
---

## What it does

Users can sign in with Google on the web. The API registers Google only when both
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set; otherwise it boots with email and password
and logs a warning. Scopes are Better Auth's Google default, `openid email profile`, and the account
chooser is always shown (`prompt: select_account`).

## Kaipu Cloud

Behind `kaipu.app`, the Convex deployment handles Google sign-in (`apps/cloud/convex/auth.ts`). It
builds the redirect URI from its `SITE_URL`, so production needs
`https://kaipu.app/api/auth/callback/google` on the prod client, added without removing the current
ones. `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` come from Infisical `prod`, tag `cloud`, by
`bun env:push prod` ([Secrets layout](/deployment/secrets-layout/)); with only one of the two set, the
server refuses sign-in. A self-hosted server registers `<its address>/api/auth/callback/google`. The
rest of this page is about the old API, `apps/server-hono`.

## How it works

- Better Auth builds `redirect_uri` from `BETTER_AUTH_URL` plus `/api/auth/callback/google`.
- `BETTER_AUTH_URL` is the **web** origin. The browser talks only to the web Worker, which proxies
  `/api/auth/*`, and the OAuth `state` cookie lives on the web origin.
- Only the redirect flow is used; id-token sign-in is disabled (`disableIdTokenSignIn`).

| Environment | `BETTER_AUTH_URL`       | Redirect URI to register                         |
| ----------- | ----------------------- | ------------------------------------------------ |
| Dev         | `http://localhost:3001` | `http://localhost:3001/api/auth/callback/google` |
| Prod        | `https://kaipu.app`     | `https://kaipu.app/api/auth/callback/google`     |

**Google Cloud Console** ("Google Auth Platform"), in the account that owns Kaipu's assets:

1. Project `Kaipu`. Branding: app name `Kaipu`, audience External, contact `contacto@niway.dev`,
   home `https://kaipu.app`, the `/legal/privacy-policy` and `/legal/terms-and-conditions` pages,
   authorized domain `kaipu.app`. A logo triggers brand verification.
2. Audience: _Testing_ allows at most 100 listed test users; _In production_ is required for a
   public launch. Data access: only the three scopes above.
3. Create two _Web application_ clients, `kaipu-web-dev` and `kaipu-web-prod`, each with its origin
   and redirect URI from the table. The secret may be shown only once.

**Where the values go:**

- Dev, Infisical tag `server-hono`: `/auth/GOOGLE_CLIENT_SECRET`, `/public/GOOGLE_CLIENT_ID`,
  `/public/BETTER_AUTH_URL` ([Secrets layout](/deployment/secrets-layout/)). Then `bun env:pull`.
- Prod, old API: it is no longer released, so the Worker `kaipu-api` keeps the values of its last
  release. Change one by hand with `wrangler secret put`.

**Verify locally:** with `bun run dev`, `POST` `{"provider":"google","callbackURL":"/dashboard"}` to
`http://localhost:3001/api/auth/sign-in/social`. The returned URL must carry the dev redirect URI.

## Decisions

- **The redirect URI points at the web origin:** a callback on the API origin arrives without the
  `state` cookie and fails with a state mismatch. _Rejected:_ the API URL. _Reopen when:_ browsers
  call the API directly.
- **Apex only in production, with `www` redirected to it:** the `state` cookie is host-only, so a flow
  started on `www` and finished on the apex fails. _Rejected:_ registering both hosts. _Reopen when:_
  `www` must serve the app.
- **Separate dev and prod clients:** a dev secret lives in laptop `.env` files and must not reach
  prod. _Rejected:_ one shared client.

## Gotchas

- **The `www` → apex 301 exists only in the Cloudflare dashboard** (checked 2026-10-21). Production
  `CORS_ORIGIN` is the apex, so without the rule requests from `www` also fail the Better Auth origin
  check and the `/api/v1/*` CSRF check with a 403. Restore it, or add `https://www.kaipu.app` to
  `CORS_ORIGIN` (that does not fix the OAuth cookie).
- **No Google sign-in on preview versions:** Google accepts no wildcard redirect URI, so
  `*.workers.dev` Version URLs cannot be registered.
- **Changing `BETTER_AUTH_URL` changes Better Auth's base URL for every caller**, including the
  desktop app, which calls `kaipu-api` directly. Smoke-test web and desktop sign-in before releasing.
- `BETTER_AUTH_URL` must not end with a slash; the env schema rejects it at boot.
- Whether the console and production secrets are configured cannot be read from the repository; check
  names with `wrangler secret list` on `kaipu-api`. No secret value goes in Git, chat or a PR.
