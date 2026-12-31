---
title: Authentication hardening
description: How sign-in and cookie writes are protected - rate limits keyed by the visitor's address (also behind the kaipu.app proxy), an origin check on /api/v1, Lax cookies and the password and secret rules.
lastVerified: 2026-12-31
paths:
  - packages/infra-auth/src/config
  - packages/infra-cloudflare/src/proxy-handler.ts
  - packages/infra-db/src/schema/auth.ts
  - packages/infra-env/src/server.ts
  - apps/server-hono/src/middleware/csrf.ts
  - apps/server-hono/src/lib/account-linking.ts
  - apps/web-hono/src/lib/auth/get-auth-session.ts
  - apps/web-hono/src/lib/cloud-proxy.ts
  - apps/web-hono/src/server.ts
  - apps/cloud/convex/lib/authRateLimit.ts
  - packages/domain/src/constants/web-proxy.ts
---

## What it does

It limits how fast anyone can try passwords or make the API send email, refuses writes that another
site tries to make with a signed-in browser, and cleans up an account when the real owner of an
address claims it with Google. The desktop app sends a bearer token and no cookie, so the cookie
rules do not apply to it; the rate limits do.

## How it works

1. Better Auth counts requests per client address and path in the `kaipu_record_rate_limit` table.
   The address comes only from `cf-connecting-ip`.
2. Stricter rules apply to sign-in (5 a minute), sign-up (10 an hour), reset request and
   verification send (5 an hour), reset (10 in 15 minutes) and the desktop code exchange
   (10 a minute). Everything else: 100 in 10 seconds. `/get-session` is not counted.
3. On `/api/v1/*`, a write that carries a cookie must come from an allowed `Origin`
   (`CORS_ORIGIN`, `PUBLIC_WEB_URL`, `BETTER_AUTH_URL`), or with no `Origin`, from
   `Sec-Fetch-Site: same-origin` or `none`. Better Auth does its own check on `/api/auth/*`.
4. The session cookie is `SameSite=Lax; Secure; HttpOnly`. Linking or unlinking an account,
   editing the user, listing sessions and minting a desktop code ignore the cookie cache and read the database: the
   `live-session` plugin removes the cache cookie from those requests before anything reads it.
5. `kaipu.app` is Kaipu Cloud's official address (production switches only with the owner's
   releases). The website's Worker passes `/api/auth`, `/api/v1`, discovery and the app's pages to
   the Convex deployment, which has its own limits, never `/ops`, and matches whole path segments.
6. The Worker removes every address and proxy header the caller sent and, with `WEB_PROXY_SECRET`,
   sends `cf-connecting-ip` as `x-kaipu-client-address` with `x-kaipu-proxy-secret`. Its own session
   check does the same, and gives the page only the user's id: the full answer carries the token.
7. The deployment believes that address only with a matching secret of 32 characters or more, keys
   the limits on it and records it on the session.
8. Coming back, cookies lose any `Domain` and stay one header each (an `Expires` date has a comma),
   `set-auth-token` is removed, and `/api/auth` and `/api/v1` answers are `private, no-store`.
   On a `*.workers.dev` address the Worker sends neither header and only reads, because it holds
   production's secrets there too. Those addresses are off ([CI/CD](/deployment/ci-cd-pipelines/)).

## Decisions

- **The website names the visitor with a shared secret** (`WEB_PROXY_SECRET`): the deployment has a
  public address of its own, so a plain header could be forged to dodge a limit or to lock someone
  else out. _Rejected:_ trusting a plain header; serving the deployment at `cloud.kaipu.app`, which
  needs Convex Pro. _Reopen when:_ clients can reach a custom deployment domain without the Worker,
  or Convex can be told which proxy to trust.
- **One web UI: the app Convex hosts, served through the Worker.** The website has no sign-in,
  dashboard or account pages of its own: two copies had diverged, and only the app is bilingual and
  follows discovery. _Rejected:_ repairing the website's pages. _Reopen when:_ the website needs a
  signed-in page the app cannot serve.
- **The website strips `set-auth-token` for every caller:** a script on the page could read it, which
  the `HttpOnly` cookie prevents. The desktop reads the signed token from `Set-Cookie`. _Rejected:_
  passing it by `Origin`, which a same-origin `GET` does not send. _Reopen when:_ a client cannot
  read `Set-Cookie`.
- **Rate-limit counters live in Postgres** (`storage: "database"`): the table is shared by every
  isolate and location, Better Auth increments it atomically, and it needs no new binding.
  _Rejected:_ process memory (per isolate, so no limit), Workers KV (one write a second per key,
  eventually consistent), the Workers Rate Limiting binding (per location, permissive by design),
  Durable Objects (exact, but a class, binding and migration for a few requests a minute), a
  Cloudflare zone rule alone (never sees the desktop or `workers.dev`; it is an optional outer
  layer). _Reopen when:_ the limiter shows in sign-in latency or Neon load, a path must be
  throttled without a database read, Better Auth changes database storage, or people behind one
  shared address hit the limits.
- **The limiter is enabled explicitly**, off only under the test runner: the Worker sets no
  `NODE_ENV` of its own. _Rejected:_ Better Auth's production default. _Reopen when:_ never
  without another explicit switch.
- **Requiring a verified email to sign in is off** (owner, 2026-09-15; confirmed for this work):
  Cloud uploads are gated on `emailVerified` instead, and the desktop browser sign-up needs a
  session. _Rejected:_ `requireEmailVerification`. _Reopen when:_ the owner wants sign-up to stop
  revealing which addresses exist, or unverified accounts are abused; it needs a "check your email"
  state on the desktop done page first.
- **Claiming an unverified address with Google removes every earlier way in** (password, every
  linked account, sessions, pending links and codes): whoever registered it never proved they own the inbox, and a Google
  account they linked would survive as a back door. _Rejected:_ removing only the password.
  _Reopen when:_ verification becomes required, so nothing can be linked before it.
- **Endpoints that grant lasting access ignore the cookie cache** (`LIVE_SESSION_PATHS`): a
  revoked session must not link a Google account or mint a desktop session. _Rejected:_ turning
  the cache off (a database read on every page load). _Reopen when:_ a new Better Auth endpoint or
  plugin grants access from a session; add it to the list.
  The plugin works on the raw request because endpoints that validate their own query drop
  `disableCookieCache`, and a before-hook does not see what `bearer()` changed.
- **The CSRF check is in the API**, so it covers every entry path. _Rejected:_ the web proxy only;
  double-submit tokens. _Reopen when:_ a client must write with a cookie from another site.
- **`SameSite=Lax`**, not `Strict` (arriving from an email link must keep the session) or `None`
  (nothing cross-site needs the cookie). _Reopen when:_ the app is embedded in another site.
- **Passwords keep the stored `salt:hash` scrypt format**, now async with `timingSafeEqual`.
  _Rejected:_ Better Auth's hasher, which cannot read existing hashes. _Reopen when:_ the cost
  parameters must rise; that needs a versioned format.
- **`BETTER_AUTH_SECRET` is at least 32 characters** and the API refuses to boot otherwise: it
  signs cookies and bearer tokens. _Rejected:_ Better Auth's warning. _Reopen when:_ never.

## Gotchas

- Without `cf-connecting-ip` every user shares one bucket per path (key `no-trusted-ip|<path>`), so
  five bad sign-ins lock everyone out for a minute. Check the table's keys after changing a proxy
  in front of the API.
- If the website and the deployment hold different `WEB_PROXY_SECRET` values, sign-in still works
  but all visitors share one limit; the deployment logs one warning.
- The limiter needs its table: deploy the schema before the API, or every auth request fails.
- `www.kaipu.app` is not an allowed origin. The Cloudflare redirect to `kaipu.app` is load-bearing.
- The 10-minute session cookie cache means a revoked session can still be read for up to 10
  minutes by a browser that holds the cached cookie.
