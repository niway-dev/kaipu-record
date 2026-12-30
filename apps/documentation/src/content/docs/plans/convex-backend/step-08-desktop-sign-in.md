---
title: "Step 08: sign in from the desktop without a URL scheme"
description: "Convex backend plan (ephemeral): RFC 8252 loopback return for Google, and email and password in the app."
sidebar:
  order: 8
---

**Branch:** `feat/desktop-loopback-sign-in`, on top of `feat/desktop-unlimited-capacity` · **Depends on:** step
09, and step 06 merged.

## Goal

Two ways to sign in from the desktop app, both on any server:

1. **Google** (and any browser sign-in): the app opens the system browser and listens on `127.0.0.1`. The
   server's page sends the one-time code back there.
2. **Email and password**, typed in the app.

Today the return uses `kaipu://`, which needs a packaged and registered app. A loopback listener
([RFC 8252, section 7.3](https://datatracker.ietf.org/doc/html/rfc8252#section-7.3)) also works in development.

This reverses two recorded decisions in `features/desktop-browser-sign-in.md` (no password field; loopback
rejected) by the owner's choice. Rewrite both bullets in this pull request.

## Flow

```mermaid
sequenceDiagram
  participant App as Desktop app
  participant Web as Server's web page
  participant API as Server's auth routes
  App->>App: listen on 127.0.0.1, port chosen by the OS
  App->>Web: open browser: state, code_challenge, port
  Web->>API: sign in (Google or email)
  API-->>Web: one-time code bound to the challenge
  Web->>App: http://127.0.0.1:port/callback?code&state
  App->>API: exchange code + verifier
  API-->>App: new session token for this device
```

## Files

- Create `apps/kaipu-record/src/main/services/loopback-listener.ts` and
  `src/main/services/email-sign-in.ts`, with tests.
- Change `src/main/services/browser-sign-in.ts`, `src/main/infrastructure/auth-store.ts`,
  `src/main/index.ts:1110-1125` and `:338`, `src/main/deep-link-router.ts`, the auth IPC and preload types,
  `src/renderer/src/pages/auth/auth-page.tsx`, `features/auth/use-auth-status`, `src/shared/types/auth.ts`,
  `src/shared/ui-map.ts:786`, `ui-catalog/catalog/sign-in.ts`, and the `auth` messages in `packages/i18n`.

## Exemplars

- Rumik `apps/desktop-tauri/src-tauri/src/oauth_loopback.rs:76` and `:145`: a request with the wrong state does
  not end the wait.
- Kaipu `src/main/services/browser-sign-in.ts:92`: how the plugin client is built.

## Listener requirements

- Node's `http` server bound to `127.0.0.1` with port `0`. Never `0.0.0.0` and never `localhost`, which can
  resolve to IPv6.
- One attempt at a time. A new attempt closes the previous listener. It closes on success, on cancel, on quit and
  after 10 minutes.
- Accept only `GET /callback` whose `Host` is `127.0.0.1:<port>`. Anything else gets 404 or 400 **and the
  listener keeps waiting**. Otherwise any local program or web page could end a sign-in by sending one request.
- Compare `state` with the attempt before calling `authenticate`. The plugin removes only the verifier stored for
  the code's own state, so a forged code with an unknown state cannot burn the real one. Keep a test that proves
  it.
- Limits: 8 KB of headers, 2 s to read a request, no body, no CORS headers, `Connection: close`.
- Answer with a small static page: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`. It says "You are signed in. Return to
  Kaipu." and contains no value from the request. Then bring the app to the front.
- If the port cannot be opened, continue without `port`: the page shows the code to paste.
- Never log the code, the state or the callback address.

## Exchange

Keep `electronClient` from `@better-auth/electron` for PKCE and the exchange; do not write that cryptography
here. `signInURL` is fixed per client and now carries the port, so create one client per attempt instead of the
map at `browser-sign-in.ts:111`. `begin` and `exchange` must use the same client. Keep the paste fallback, the
error mapping and the rule in the gotchas: never call `setupMain`.

Stop routing `kaipu://` links to sign-in. Keep the scheme registered and the router for its reserved links.

## Email and password

- The renderer sends the form once over IPC. The **main process** posts to `/api/auth/sign-in/email` or
  `/sign-up/email` with `Origin: kaipu-record://app`, as `resendVerificationEmail` does in
  `src/main/services/auth-client.ts`. The renderer never sees the token.
- The token comes from `set-auth-token`, with the `Set-Cookie` fallback at `browser-sign-in.ts:65`. It is stored by
  the same path as the browser sign-in, encrypted.
- Never store, cache or log the password. Clear the field on success and on leaving the page.
- Errors: wrong email or password (one message for both), too many attempts, sign-up not allowed on this server,
  password too short, no connection, server error. Add the kinds to `AuthError`; the exhaustive `switch` in
  `auth-page.tsx:50` then forces a message for each.
- "Forgot password" opens `{webUrl}/auth/forgot-password` in the browser, and only when the server offers it.

## Screen

"Continue with Google" when the server offers it, then email and password, then "Create account". While waiting for
the browser: cancel, open the browser again, paste a code. Read what the server offers from
`/.well-known/kaipu.json`; if that fails, show both and let the server answer.

Follow the desktop UI map rule: new areas in `src/shared/ui-map.ts`, `uiArea(...)` on each root, a catalog state
for each. `apps/kaipu-record/src/shared/**` must not import a value from a workspace package.

## Threat notes for the reviewer

Another local program that races the callback; DNS rebinding (the `Host` check); a web page that probes ports; a
code replayed after success; the password in IPC logs or crash reports; a listener left open.

## Boundaries

- One server per run, as today. Step 10 adds profiles.
- No embedded browser window: Google blocks it.
- **After this merges, no desktop release until step 12.** Say so in the pull request.

## Verification

```bash
bun run --filter kaipu-record test && bun run --filter kaipu-record check-types
bun run verify
```

Tests for every listener rule: wrong path, wrong host, wrong state then the right one, oversized headers, slow
client, second attempt, timeout, quit, port refused.

Real run on a development deployment: Google, email sign-in, email sign-up, wrong password, cancel, paste. State the
operating system used; list the others as not verified.

## Evidence

A video of the Google flow from click to signed in. Captures of the form, each error and the waiting state.
Test output.
