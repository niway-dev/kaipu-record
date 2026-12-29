---
title: Authentication hardening
description: How the API protects sign-in and cookie writes - database-backed rate limits keyed by the Cloudflare client address, an origin check on /api/v1, Lax cookies and the password and secret rules.
lastVerified: 2026-12-28
paths:
  - packages/infra-auth/src/config
  - packages/infra-cloudflare/src/proxy-handler.ts
  - packages/infra-db/src/schema/auth.ts
  - packages/infra-env/src/server.ts
  - apps/server-hono/src/middleware/csrf.ts
  - apps/server-hono/src/lib/account-linking.ts
  - apps/web-hono/src/lib/auth/get-auth-session.ts
  - apps/ops/src/server-functions/session.ts
---

## What it does

It limits how fast anyone can try passwords or make the API send email, refuses writes that another
site tries to make with a signed-in browser, and cleans up an account when the real owner of an
address claims it with Google. The desktop app sends a bearer token and no cookie, so the cookie
rules do not apply to it; the rate limits do.

## How it works

1. Better Auth counts requests per client address and path in the `kaipu_record_rate_limit` table.
   The address comes only from `cf-connecting-ip`; the web proxy drops `x-forwarded-for`,
   overwrites `x-real-ip` with that address (Cloudflare can derive `cf-connecting-ip` from it
   inside one zone), and the server-side session checks in web-hono and ops forward
   `cf-connecting-ip`.
2. Stricter rules apply to sign-in (5 a minute), sign-up (10 an hour), reset request and
   verification send (5 an hour), reset (10 in 15 minutes) and the desktop code exchange
   (10 a minute). Everything else: 100 in 10 seconds. `/get-session` is not counted.
3. On `/api/v1/*`, a write that carries a cookie must come from an allowed `Origin`
   (`CORS_ORIGIN`, `PUBLIC_WEB_URL`, `BETTER_AUTH_URL`), or with no `Origin`, from
   `Sec-Fetch-Site: same-origin` or `none`. Better Auth does its own check on `/api/auth/*`.
4. The session cookie is `SameSite=Lax; Secure; HttpOnly`. Linking or unlinking an account,
   editing the user, listing sessions and minting a desktop code ignore the cookie cache and read the database: the
   `live-session` plugin removes the cache cookie from those requests before anything reads it.

## Decisions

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
  five bad sign-ins lock everyone out for a minute. Check the table's keys after changing the proxy
  or the service binding.
- The limiter needs its table: deploy the schema before the API, or every auth request fails.
- `www.kaipu.app` is not an allowed origin. The Cloudflare redirect to `kaipu.app` is load-bearing.
- The 10-minute session cookie cache means a revoked session can still be read for up to 10
  minutes by a browser that holds the cached cookie.
- `ops.kaipu.app` is not in production `CORS_ORIGIN`, so its sign-in answers
  `403 INVALID_ORIGIN` there. Add it before releasing ops.
