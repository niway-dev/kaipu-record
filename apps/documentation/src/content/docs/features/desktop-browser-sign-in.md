---
title: Desktop sign-in through the browser
description: How the desktop app signs in on kaipu.app in the system browser and returns through a kaipu:// link carrying a single-use code bound to PKCE and state, with a paste-code fallback.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/services/browser-sign-in.ts
  - apps/kaipu-record/src/main/deep-link-router.ts
  - apps/kaipu-record/src/main/infrastructure/auth-store.ts
  - apps/server-hono/src/lib/desktop-auth.ts
  - apps/web-hono/src/components/desktop-auth
  - apps/web-hono/src/routes/auth/desktop
  - packages/domain/src/constants/desktop-auth.ts
---

## What it does

The desktop app has no password field. "Sign in" and "Create account" open `kaipu.app/auth/desktop`
in the default browser, where the person uses any method the web offers. A browser that already has
a session shows "Continue as ..." and "Switch account" instead of asking again. The browser then
returns to the app through a `kaipu://auth/callback` link, and the app exchanges the code in it for
its own session on that device. The long-form walkthrough, with the flow diagram and the pages, is
the [desktop browser sign-in backlog doc](/backlog/desktop-browser-sign-in/).

## How it works

1. The server registers the official `@better-auth/electron` plugin with the public client id
   `kaipu-desktop`. Better Auth and the plugin are versioned together (1.7.11, root catalog). The
   client id, the `kaipu` scheme, the callback path and the trusted origin `kaipu:/` are shared
   constants in `@kaipu/domain/constants`, so the server, the web and the desktop cannot drift.
2. The desktop plugin client makes the PKCE verifier (S256) and the state, then opens
   `/auth/desktop`. Sign-up opens the same page with an `intent` marker. The plugin's cookie jar is
   in memory only.
3. The web pages `/auth/desktop` and `/auth/desktop/done` sign the person in (or confirm the current
   account) and mint the code: 32 random characters, stored with the challenge and state, valid 300
   seconds. The done page hands it back through the `kaipu://` link.
4. The deep-link router receives the link from macOS `open-url`, a cold-start argv or a second
   launch, queues it until the app is ready, and passes the code to the auth store. The auth store
   only accepts it between "Sign in with your browser" and a finished exchange or Cancel, and runs
   one exchange at a time.
5. The exchange creates a new session for that device. The signed bearer token goes through the
   existing auth store into `auth.enc`, encrypted with `safeStorage`; every API caller keeps sending
   `Authorization: Bearer`.
6. If the link cannot open the app, the done page shows the code with a copy button and the app
   accepts the pasted value. It is the same exchange, completed by hand.

## Contracts

- **The code is single use and lasts 300 s.** It is bound to the PKCE challenge and the state, so an
  app that intercepts the link cannot use it.
- **The only persistent session is the bearer token in `auth.enc`.** The plugin's cookie jar is
  emptied after every exchange.
- **The router never logs a URL.** The link carries the code in its fragment; an unknown path logs
  only the path.
- **`kaipu://billing/refresh` is reserved and inert.** It is recognized and ignored.

## Decisions

- **No password field in the app:** Google refuses OAuth inside embedded web views, and RFC 8252
  forbids embedded user agents for native sign-in. A system browser also keeps the address bar,
  password managers and passkeys. _Rejected:_ keeping the in-app form and adding Google in a web
  view, which Google blocks. _Reopen when:_ custom-scheme return fails for a noticeable share of
  sign-ins (blocked by browsers or managed devices): promote the paste code, or add device code, as
  the default.
- **The exchange makes a new session for the device, never reusing the browser's:** every desktop
  sign-in is its own session row with user agent and IP, so a future "Your devices" page could list
  and revoke them. That page is not built. _Reopen when:_ a second desktop client (another product
  on the same accounts) needs sign-in: revisit the public client id and the scheme.
- **The official `@better-auth/electron` plugin, after upgrading Better Auth to 1.7:** the
  security-critical exchange is not our code to maintain. _Rejected:_ a hand-built exchange on the
  old 1.4.18 (we would own it, and the plugin would replace it at the next upgrade), a loopback
  redirect (the browser ends on a "close this tab" page and the plugin does not implement it), and
  device code only (typing a code is worse when the browser is on the same computer). _Reopen
  when:_ the plugin is abandoned or lags a Better Auth release we need: replace it with a
  hand-built exchange behind the same desktop port.
- **The bearer token in `auth.enc` stays the one persistent session:** sessions created before this
  change stay valid and no API caller changes how it authenticates. _Rejected:_ letting the plugin
  keep its own cookie jar, which leaves two stores of one session for no gain.
- **A paste-code fallback:** a browser or policy may block the scheme, and macOS routes custom
  schemes only to packaged apps, so it is also the development path. _Reopen when:_ custom-scheme
  return fails often (see the first decision).
- **Scheme `kaipu`, not the reverse-domain form RFC 8252 suggests:** the readable name wins because
  PKCE makes an intercepted code useless, which is the risk the reverse-domain form reduces.
  _Reopen when:_ a second desktop client appears.
- **`kaipu://billing/refresh` is reserved:** a successful web checkout will only ask the app to
  refresh its entitlements, never grant anything through the link.

## Gotchas

- **Never wire the plugin's `setupMain`.** It takes a second single-instance lock and registers its
  own `second-instance` handler, which focuses the window mid-recording. The app keeps one lock in
  `apps/kaipu-record/src/main/index.ts`, and a test in `deep-link-router.test.ts` fails if
  `setupMain` appears.
- **`DESKTOP_TRUSTED_ORIGINS` still carries `kaipu-record://app`.** The resend-verification call in
  `apps/kaipu-record/src/main/services/auth-client.ts` still sends it as its Origin. Drop it only
  once no supported build does.
- **Dev builds do not register the scheme** (`app.isPackaged` gates it, and `electron-builder.yml`
  registers `kaipu` for packaged builds), so a dev run uses the paste code. `MAIN_VITE_WEB_URL`
  names the web origin; when it is missing, sign-in reports "not configured" instead of failing.
- **The pasted value is the readable cookie value** (base64url of identifier and state), not the
  bare 32-character code. The first exchange attempt consumes the PKCE verifier even when it fails,
  so after a failed paste the person starts again from the app.
- **`GET /electron/init-oauth-proxy` exists but nothing uses it.** The browser-driven flow does not
  need it.
- **The web proxy client stays apart from the regular one.** `apps/web-hono/src/lib/auth/desktop-auth-client.ts`
  is imported only by the desktop pages, so the public pages never load it.
