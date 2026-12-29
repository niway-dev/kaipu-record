---
title: "Step 08: Sign-in without a web app"
description: "Convex backend plan (draft, ephemeral): step-08-webless-sign-in."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Reference: ~/Documents/Workspace/Personal/rumik-workspace. Depends on 07.

## Goal

A deployment with only Convex supports sign-up, sign-in, Google, email verification and password reset from the desktop app.

## Files

- `packages/convex-api/convex/lib/desktopRoutes.ts`: `GET /auth/desktop/callback` bridge relaying the one-time token to `127.0.0.1:<port>` (state-checked) or `kaipu://auth/callback`; `lib/authPages.ts`: minimal HTML pages for "email verified" and "set a new password" (served when `PUBLIC_WEB_URL` is unset; otherwise links keep pointing to web-hono).
- Better Auth `crossDomain` + one-time-token plugins added alongside the electron plugin (step 02).
- Email: `EMAIL_PROVIDER` = `resend` | `console` | `none` (port `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/lib/email.ts`). With `none`: first account becomes owner and verified; others unverified but not blocked from uploads (step 03 gate).
- Desktop: `apps/kaipu-record/src/main/services/` in-app email/password sign-in and sign-up against the active server; Google through the loopback listener; renderer sign-in screen with the two options. Register areas in `apps/kaipu-record/src/shared/ui-map.ts` + catalog states.
- Living docs: `features/desktop-browser-sign-in.md`, `features/authentication-hardening.md`.

## Exemplars

`~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/lib/desktopRoutes.ts:15-23`, `~/Documents/Workspace/Personal/rumik-workspace/apps/desktop-tauri/src/lib/auth-client.ts:30-49`, `~/Documents/Workspace/Personal/rumik-workspace/docs/features/desktop-tauri.md:115-133,383-385` (gotchas: exact https trusted origin, empty `Better-Auth-Cookie` header).

## Boundaries

Kaipu Cloud's existing browser flow (`MAIN_VITE_WEB_URL/auth/desktop`) keeps working. No server profiles here (step 09).

## Verification

Convex tests for the bridge (bad state rejected, token relayed once), pages, email providers. Desktop unit tests for the clients. UI captures (verify skill): sign-in screen, Google return, verified page. `bun run verify` green.
