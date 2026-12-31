---
title: Admin mode
description: How an admin account switches the desktop app between User mode and Admin mode, where the permission comes from, why the mode is fixed at launch, and how it turns every release flag on.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/admin-mode.ts
  - apps/kaipu-record/src/main/admin-mode-ipc.ts
  - apps/kaipu-record/src/shared/admin-mode.ts
  - apps/kaipu-record/src/main/infrastructure/auth-store.ts
  - apps/kaipu-record/src/renderer/src/pages/settings/admin-mode-settings.tsx
  - apps/kaipu-record/src/renderer/src/features/analytics/analytics-client.ts
  - apps/kaipu-record/src/main/tray-menu.ts
  - packages/domain/src/schemas/admin.ts
  - apps/server-hono/src/modules/me/me.router.ts
---

## What it does

An account listed as an admin on the server sees an **Admin mode** switch in Settings → App. In User
mode the app evaluates flags as it does for everyone. In Admin mode every release flag (a flag whose
code default is `false` on the running OS) reads `true`, so the owner tests unreleased features on a
production install without touching PostHog. The mode is remembered, applies on the next launch, and
a crown badge in the title bar shows it. Accounts that are not admins see nothing of it.

For flag resolution order and the day-to-day how-to, see [analytics and flags](/desktop/analytics-and-flags/).
The allowlist variable's place in Infisical is in [secrets layout](/deployment/secrets-layout/).

## How it works

1. The [active server](/features/server-profiles/) reads `ADMIN_USER_IDS` (comma-separated user ids).
   `GET /me/entitlements` adds `userId` and `admin` for the session's user; `isAdminUser` is true only when the id is in the list, so a
   missing, empty or blank variable makes nobody an admin.
2. On every successful session check the desktop's auth store takes the answer through
   `adminAnswerFor`: `admin` counts only when the answer names the current session's user. The
   result is stored with the session on disk and seeded from there at startup, so it holds offline.
   A late answer for a previous account is dropped whole and never written back. `userId` and
   `admin` are stripped from the plan cache and from what the renderer receives.
3. The `adminMode` setting (default `false`) is the user's wish. Before any window exists, main
   computes the mode once with `computeAdminMode`: signed in, and `admin`, and `adminMode`.
4. Main stores it (`setLaunchAdminMode`) and passes `--kaipu-admin-mode=1` to every window through
   the same additional-arguments channel as the flag overrides. The preload reads it synchronously, so
   a window knows the mode before its first render. A second-instance launch is treated as not ready until the launch mode is set, so no window is created without the argument.
5. In the renderer, `flagState` resolves a flag: dev override, then `true` when the code default is
   `true`, then Admin mode if the flag is a release flag on this platform, then the ops panel, then
   PostHog, then the code default. `releaseFlagsFor(platform)` and `isReleaseFlag` derive release flags from
   `FLAG_PLATFORM_DEFAULTS`, so Admin mode elevates only flags that are `false` on the running OS.
6. Changing the switch, or an account change that alters the stored permission, does not change the
   running process. `adminModeState` reports `restartPending` when a relaunch would run in a
   different mode, and Settings → App shows "Restart to apply" with **Restart now**. Restart goes
   through the quit guards (a recording or an export asks first), then relaunches on `will-quit`.
7. While the process runs in Admin mode the title bar shows the badge, and the tray menu has an
   **Admin mode** line that opens Settings → App.

## Contracts

- **Only the main window changes the preference or restarts the app.** The state read is open to every
  window; the set and relaunch handlers refuse other senders.
- **The tray line is present for an admin account or while the process runs in Admin mode.** It is
  checked when the mode is effective and unchecked for an admin in User mode. A non-admin gets none.
- **An older server sends no `admin`, which means not admin.** The answer must also carry the current
  user's id.
- **Platform checks and plan entitlements still apply** on top of an elevated flag.

## Decisions

- **Permission is decided on the server from an allowlist, `ADMIN_USER_IDS`:** it sits in Infisical
  `/public`, and the API returns it as `admin`. _Rejected:_ a role column with Better Auth's admin
  plugin (a schema change and a production `db:push` for one admin), and coupling it to the ops
  panel's Access-only operator check (the two grant different powers and the ops panel has no
  user-id allowlist). _Reopen when:_ there are more than a handful of admins; a database role then
  replaces the allowlist.
- **The permission is bound to the session's user id:** an answer naming another user is discarded, it
  is cleared on sign-out, and it is kept offline until the next good check. This stops a slow answer
  for account A from granting admin to account B.
- **`adminMode` is a preference, not authority:** the effective mode is `adminMode && admin`, because
  `settings.json` can be edited by hand.
- **The mode is fixed at launch and applies on restart:** the screenshot editor latches `image-canvas`,
  `image-inspect` and `image-text` at mount, and main keeps the flag values the renderer reports, so a
  mid-session change would leave the badge and the behavior disagreeing. Signing out keeps the badge
  for the rest of the session. _Rejected:_ switching live (a half-applied switch shows one mode and
  behaves in the other).
- **Admin mode forces release flags only:** platform checks and plan entitlements still apply, and Labs
  flags (user opt-in experiments, not built) are not forced; see the
  [Console on admin-kit and Labs design](/specs/2026-11-05-console-on-admin-kit-and-labs-design/).
- **There is no per-flag kill switch in Admin mode:** recovery from a broken flagged feature is to sign
  out, or set `adminMode` to `false` in `settings.json`, then relaunch. _Rejected:_ per-flag toggles in
  production (more than the owner needs). _Reopen when:_ a second kind of staff needs a different flag
  subset, or a flag needs a kill switch that beats Admin mode; a server-provided flag map then replaces
  the all-on rule.
- **Revocation takes effect on the first launch after a successful session check stores the new
  answer:** a running session keeps its mode, and offline the last answer holds.
- **The client gate is visibility, not security:** the code is public (AGPL), so server permissions and
  plan entitlements stay enforced on the server. _Rejected:_ keeping PostHog device-id targeting
  (invisible, per device, and it needs the PostHog panel).

## Gotchas

- **The `shared/` directory of the desktop app takes no value import from a workspace package.** It reaches
  the preload bundle, so `shared/admin-mode.ts` keeps the wire fields as literals and `admin-mode.test.ts`
  imports the domain schema to pin them.
- **Keep the Infisical allowlist in sync by hand.** The old API is no longer released, so a change
  reaches it only through a hand deploy; a user id that is not in the list is not an admin.
- **Removing the PostHog device-id conditions from the release flags is an owner-side step.** It
  happens after the owner runs a build with Admin mode on both installs; code cannot show whether it has
  been done.
- **"Restart now" can be held up.** It goes through the quit guards, so a recording or an export in
  progress asks first.
