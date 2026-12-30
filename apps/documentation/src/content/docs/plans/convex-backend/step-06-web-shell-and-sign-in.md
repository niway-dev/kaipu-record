---
title: "Step 06: the server's own web app, with sign-in"
description: "Convex backend plan (ephemeral): static web app on Convex, authentication pages and the desktop bridge."
sidebar:
  order: 6
---

**Branch:** `feat/cloud-web-sign-in`, bottom of the Web stack, from `main` · **Depends on:** step 04 merged.

## Goal

Every Kaipu server hosts its own web app on its own address. This step builds the shell, the authentication
pages and the bridge that returns a desktop sign-in to the app. Step 07 adds the account and video pages.

The pages already exist in `apps/web-hono`. This is a move to a static app, not a redesign.

## Hosting

`@convex-dev/static-hosting` in **app-owned root mode** (`INTEGRATION.md`, "App-owned root routing"):

- `convex/convex.config.ts`: `app.use(staticHosting)` with no `httpPrefix`.
- `convex/http.ts`: `registerStaticRoutes(http, components.staticHosting)` as the **last** registration.
  Exact and longer routes win, so `/api/auth/*` and `/.well-known/*` keep their addresses. That is what
  makes plain first-party cookies work.
- Deploy with `npx @convex-dev/static-hosting deploy`. Do not use its `--cdn` mode.

Limits: 1,800 files, a 2 MiB manifest, `GET` only, no custom headers. Put a content security policy in a
`<meta>` tag of `index.html`: `default-src 'self'`; `connect-src 'self'`; `img-src` and `media-src`
`'self' https: data: blob:` (the R2 address is only known at run time); `object-src 'none'`;
`base-uri 'self'`. A `<meta>` policy cannot set `frame-ancestors`; `SameSite=Lax` cookies are not sent inside
another site's iframe, which covers the signed-in pages.

## App

- `apps/cloud/index.html`, `vite.config.ts`, `src/` with TanStack Router (file routes, no Start), React 19,
  StyleX and `@kaipu/ui`. Copy the StyleX plugin settings from `apps/web-hono/vite.config.ts` exactly,
  including `runtimeInjection: false` and the tree-shaking compensation.
- Development: `vite` proxies `/api` and `/.well-known` to the local Convex site, so cookies stay
  same-origin. Add a root script `dev:cloud` that runs both.
- The app reads `/.well-known/kaipu.json` once at start. It hides Google, password reset or sign-up when the
  server does not offer them. **No setting of the server is baked in at build time**: one build serves every
  self-hoster.
- Copy the `web` namespaces it uses from `@kaipu/i18n`. Support English and Spanish, as today.
- `git mv` files where possible, so review shows the difference. Until step 12, `apps/web-hono` needs its own
  copies: where both need a file unchanged, import it from a shared package only if one already fits;
  otherwise copy it and list the copy in the pull request. Step 12 deletes the originals.

| Route                                                                   | From `apps/web-hono/src`                                                                  |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `/auth/login`, `/auth/signup`                                           | `components/auth/{sign-in-form,sign-up-form,auth-panel,auth-ui}.tsx`, `google-button.tsx` |
| `/auth/forgot-password`, `/auth/reset-password`, `/auth/email-verified` | `components/auth/{password-reset,email-verified,check-email}.tsx`                         |
| `/auth/desktop`, `/auth/desktop/done`                                   | `components/desktop-auth/*`                                                               |
| `/`                                                                     | redirect: signed in → `/videos`, else `/auth/login`                                       |

Bring the helpers with their tests: `safe-redirect`, `post-sign-in`, `google-auth`, `resend-cooldown`,
`auth-prefill`, `desktop-auth`.

New states to design with existing components: sign-up closed ("This server only accepts invited
addresses"), Google not offered, password reset not offered, server unreachable.

## Desktop bridge

The app opens
`{webUrl}/auth/desktop?client_id&state&code_challenge&port[&intent=sign-up]`.

1. `parseDesktopAuthQuery` (`lib/desktop-auth.ts`) also accepts `port`. It must match
   `/^[1-9][0-9]{3,4}$/` and lie between 1024 and 65535. An invalid port is an error page, not a guess. A
   missing port shows only the code to paste.
2. `/auth/desktop/done` reads the code with `electron.getAuthorizationCode()`, clears that cookie itself, and
   offers an **Open Kaipu** link to `http://127.0.0.1:<port>/callback?code=<code>&state=<state>` that opens in a
   new tab. **Host, scheme and path are constants.** Only the port comes from the query. Changed during the
   build: navigating the page itself loses the code when the app is not listening, a background request needs a
   looser CSP and is blocked by some browsers, and a tab opened without a click is popup-blocked.
3. Do not call `ensureElectronRedirect`: it hardcodes a URL scheme and deletes the cookie.
4. Before leaving, `history.replaceState` removes the query. The page sets
   `<meta name="referrer" content="no-referrer">`.
5. Keep the paste fallback always visible: "Nothing happened? Copy this code into Kaipu."
6. Signed in already: show the account and ask "Continue as …" or "Use another account". Never continue
   without a click, or another program could collect a code silently.

## Threat notes for the reviewer

Open redirect through `port` or `callbackURL`; a page that hands over a code with no click; a code left in
history, referrer or logs; a policy loosened to make StyleX work.

## Boundaries

- No server rendering, no Convex client, no `crossDomain` plugin, no analytics on self-hosted servers.
- No account or video page here. No marketing content.
- `apps/web-hono` keeps working unchanged.

## Verification

```bash
bun run --filter @kaipu/cloud build && bun run --filter @kaipu/cloud test
cd apps/cloud && npx @convex-dev/static-hosting upload --build   # development deployment
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "$SITE/auth/desktop/done"   # 200 text/html
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "$SITE/api/nope"            # 404 application/json
curl -s "$SITE/.well-known/kaipu.json"                                                # JSON
bun run verify
```

Tests: each port edge (`80`, `1023`, `65536`, `08080`, `1e4`, `8080@evil.com`), the closed states, and that no
sign-in answer writes a token to `localStorage`.

## Evidence

Before and after captures of every route in the table at 390 px and 1280 px, light and dark; the closed
sign-up state; the three `curl` results.
