---
title: Desktop sign-in
description: How the desktop app signs in - in the system browser, returning to a listener on 127.0.0.1 with a single-use code bound to PKCE and state, with a paste-code fallback - or with email and password typed in the app.
lastVerified: 2026-12-30
paths:
  - apps/kaipu-record/src/main/services/browser-sign-in.ts
  - apps/kaipu-record/src/main/services/loopback-listener.ts
  - apps/kaipu-record/src/main/services/email-sign-in.ts
  - apps/kaipu-record/src/main/infrastructure/auth-store.ts
  - apps/kaipu-record/src/main/deep-link-router.ts
  - apps/kaipu-record/src/renderer/src/pages/auth
  - apps/cloud/src/components/desktop-auth
  - apps/server-hono/src/lib/desktop-auth.ts
  - apps/web-hono/src/server.ts
  - packages/domain/src/constants/desktop-auth.ts
---

## What it does

Two ways to sign in, on any server. "Continue with Google" opens the web page `/auth/desktop` in the
default browser; when the person is signed in there, the page sends a single-use code to the app,
which exchanges it for its own session on that device. Below it, an email and password form signs in
or creates an account without leaving the app. The screen offers what the server's discovery
document lists, and both ways when it cannot be read. "Forgot password?" opens the web page in the
browser, only when the server says it can send the email.

## How it works

1. The server registers the official `@better-auth/electron` plugin with the public client id
   `kaipu-desktop`. The client id, the `kaipu` scheme and the trusted origin `kaipu:/` are shared
   constants in `@kaipu/domain/constants`, so server, web and desktop cannot drift.
2. For each browser attempt the app opens a one-off HTTP server on `127.0.0.1` (RFC 8252, section
   7.3). The plugin client makes the PKCE verifier (S256) and the state and opens `/auth/desktop`
   with the server's `port` (and `intent=sign-up` for an account). The plugin's cookie jar is in
   memory only.
3. The web pages sign the person in (or confirm the current account) and mint the code: 32 random
   characters, stored with the challenge and state, valid 300 seconds. The cloud web's done page
   offers "Open Kaipu", which opens `http://127.0.0.1:<port>/callback?code&state` in a new tab, and
   shows the code to copy.
4. The listener checks the request, closes, hands the code to the auth store and answers with a
   static page. The app comes to the front, except while a recording hides it.
5. The exchange creates a new session for that device. The signed bearer token goes into `auth.enc`
   in the active [server's folder](/features/server-profiles/), encrypted with `safeStorage`; every API caller sends `Authorization: Bearer`.
6. A pasted code is the same exchange, completed by hand. It is the way through when no port could
   be opened, or the browser will not reach this computer.
7. Email and password: the renderer sends the form once over IPC, and the main process posts it to
   `/api/auth/sign-in/email` or `/sign-up/email` with `Origin: kaipu-record://app`. The token is read
   from `set-auth-token`, or from the signed session cookie, which is all `kaipu.app` passes, and stored
   like the browser's.

## Contracts

- **The listener accepts one thing:** `GET /callback` with Host `127.0.0.1:<port>`, no body, and the
  state of the attempt it was opened for, matching the state inside the code. Anything else gets 404
  or 400 and the listener keeps waiting.
- **One attempt at a time, and a short life:** a new attempt, Cancel, sign-out, an email sign-in,
  success, quitting the app or 10 minutes close it. Headers over 8 KB and requests not finished in
  2 seconds are dropped, at most 32 connections are taken and a refused one is closed. No CORS
  headers; the answer page carries no value from the request and is sent with `no-store`,
  `no-referrer` and `default-src 'none'`.
- **An attempt given up on changes nothing:** its code is refused, pasted or not, and a session the
  server was already making is signed out unstored. The exchange and email sign-in wait 15 s.
- **The code is single use and lasts 300 s,** bound to the PKCE challenge and the state, so another
  program that receives it cannot use it.
- **The password is never stored, cached or logged,** and the renderer never sees the token. The
  field is cleared on success and when the browser is used instead.
- **Nothing logs a code, a state or a callback address.**
- **The only persistent session is the bearer token in `auth.enc`.** The plugin's cookie jar is
  emptied after every exchange.
- **No `kaipu://` link does anything.** The scheme stays registered, `kaipu://billing/refresh` stays
  reserved, and the router logs a link's path only.

## Decisions

- **Email and password are typed in the app:** the person signs in to any server, including a
  self-hosted one without Google, without a browser round trip; the owner chose it. The password
  lives in one IPC message and one request body. _Rejected:_ browser only, which made every sign-in
  depend on the browser coming back; an embedded web view, which Google blocks and RFC 8252 forbids.
  _Reopen when:_ the server requires something a form here cannot do (a captcha, passkeys, SSO).
- **The browser returns to a listener on `127.0.0.1`:** it needs no registered scheme, so it works in
  development and in unpackaged builds, on every server, and cannot be taken over by another program
  that registered `kaipu`; the owner chose it. _Rejected:_ the `kaipu://` link (blocked by some
  browsers and managed devices, packaged builds only), and `localhost` or `0.0.0.0` (a name can
  resolve elsewhere; the wildcard serves the network). _Reopen when:_ browsers block a page from
  opening a loopback address for a noticeable share of sign-ins: make the paste code the default, or
  add a device code.
- **The exchange makes a new session for the device, never reusing the browser's:** every desktop
  sign-in is its own session row, so a future "Your devices" page could list and revoke them. That
  page is not built. _Reopen when:_ a second desktop client needs sign-in: revisit the public client
  id and the scheme.
- **The official `@better-auth/electron` client does PKCE and the exchange:** the security-critical
  part is not our code to maintain. The plugin has no loopback support, so the listener and its state
  check are ours. _Rejected:_ a hand-built exchange. _Reopen when:_ the plugin is abandoned or lags a
  Better Auth release we need.
- **The bearer token in `auth.enc` stays the one persistent session:** existing sessions stay valid.
  _Rejected:_ letting the plugin keep its own cookie jar, two stores of one session.
- **A paste-code fallback:** a browser or policy may refuse the loopback address. _Reopen when:_ it
  goes unused.
- **`kaipu://billing/refresh` is reserved:** a successful web checkout will only ask the app to
  refresh its entitlements, never grant anything through the link.

## Gotchas

- **The listener reads the plugin's pending states** from
  `globalThis[Symbol.for("better-auth:electron")]`, because `requestAuth` does not return the state
  it makes. `browser-sign-in.loopback.test.ts` runs the real plugin and fails if an upgrade moves it.
- **On Kaipu Cloud `/auth/desktop` is the app's page,** which the website passes from the Convex
  deployment (`apps/web-hono/src/server.ts`); it has none of its own. Live with the owner's releases.
- **Never wire the plugin's `setupMain`.** It takes a second single-instance lock and focuses the
  window mid-recording. A test in `deep-link-router.test.ts` fails if it appears.
- **`kaipu-record://app` must stay a trusted origin:** email sign-in, sign-up and resend-verification
  send it.
- **The web origin is the active server's:** `MAIN_VITE_WEB_URL` for Kaipu Cloud, the discovery
  document for a custom server. When it is missing, browser sign-in reports "not configured"; email
  sign-in still works.
- **The pasted value is the readable cookie value** (base64url of identifier and state), not the
  bare 32-character code. The first exchange attempt consumes the PKCE verifier even when it fails,
  so after a failed paste the person starts again from the app.
