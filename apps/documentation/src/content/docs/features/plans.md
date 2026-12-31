---
title: Plans — Free and Pro
description: "The canonical description of Kaipu's plans: who gets cloud, how much space each plan includes, the per-file limits, and where the single source of truth lives in code. Other docs link here instead of restating numbers."
lastVerified: 2026-12-30
paths:
  - packages/domain/src/constants/plans.ts
  - packages/domain/src/schemas/subscription.ts
  - packages/domain/src/repositories/subscription.repository.ts
  - apps/cloud/convex/schema.ts
  - apps/cloud/convex/subscriptions.ts
  - packages/infra-db/src/schema/subscription.ts
---

# Plans — Free and Pro

This is the **canonical** page for what each plan includes. Other docs, specs and copy link
here instead of repeating the numbers. If a number on this page changes, it changes in the
plan table in code first (see [Single source of truth](#single-source-of-truth)) and the
tests that pin it.

All sizes are **decimal**: 1 MB = 1,000,000 bytes, 1 GB = 1,000,000,000 bytes — the units the
product shows and the server enforces.

## The plans

| Plan                                       | Who                                                     | Cloud capacity (total)      | Per video | Per screenshot |
| ------------------------------------------ | ------------------------------------------------------- | --------------------------- | --------- | -------------- |
| No account                                 | Anyone                                                  | — (no cloud; local only)    | —         | —              |
| Registered, email **not** verified         | Signed up, verification pending                         | — (no cloud uploads)        | —         | —              |
| **Free**                                   | Registered **and** email verified                       | **250 MB**                  | 1 GB      | 25 MB          |
| Free + approved beta expansion _(planned)_ | Free account whose expansion request the owner approved | 1 GB total (not 1 GB extra) | 1 GB      | 25 MB          |
| **Pro**                                    | An active `pro` subscription (today: manual grant)      | **15 GB**                   | 1 GB      | 25 MB          |

- **Recording, editing and exporting locally never need an account** and have no limits from
  this table.
- **Free = 250 MB is the sign-up incentive** (decision 2026-10-10, NIW2-232). It replaces the
  1 GB the server used to grant verified Free accounts.
- **Pro = 15 GB** comes from the accepted
  [cloud trial and approval spec](/specs/2026-09-15-cloud-trial-and-approval/), Decision 4,
  which replaced the historical 25 GB. There is no billing yet; an operator grants Pro by hand
  (see [Pro mode](/features/pro-mode/)).
- **The beta expansion to 1 GB is stated in the copy but not enforced yet.** The
  request/approval flow is a separate piece of work; until it ships, a Free account stays at
  250 MB.
- Capacity is **total occupied space** (recordings + screenshots + their thumbnails), not a
  monthly allowance. Reading and deleting never depend on it.
- A lapsed, canceled or `past_due` Pro subscription falls back to Free capacity; the plan
  name is still reported so the UI can explain it.

## Existing accounts

**Rule (owner decision, 2026-10-19):** existing accounts follow `PLANS` in
`packages/domain/src/constants/plans.ts`, with no grandfathering and no logic that preserves an
older capacity; changing a constant changes every account when the server deploys it. Today a
verified Free account created under 1 GB has 250 MB, and a manual Pro grant has 15 GB instead of
25 GB (supersedes the "preserve existing accounts' capacity" line in the
[cloud trial and approval spec](/specs/2026-09-15-cloud-trial-and-approval/)).

## When an account is over its capacity

An account can hold more than its plan allows (a Free account from the old 1 GB rule, or a lapsed
Pro grant). Then:

- **New uploads are refused** with `quota-exceeded` and the missing bytes; the reservation is
  checked atomically (`used + reserved + new ≤ capacity`), so nothing is written.
- **Nothing is deleted.** Existing assets stay readable, downloadable and deletable.
- `GET /me/storage` reports the real `usedBytes` and `availableBytes: 0`; the bar is clamped full.

## Decisions

- **The plan is its own table and port, outside Better Auth.** A one-row-per-user `subscription`
  table (`packages/infra-db/src/schema/subscription.ts`) is read through the
  `ISubscriptionRepository` port in the domain, and `deriveEntitlements` turns a row, or no row,
  into entitlements. Better Auth sees only `user`, `session`, `account` and `verification`;
  identity and billing meet in the handlers that need both (`GET /me/entitlements`, the cloud
  upload intent). A new login method then cannot break the plan schema, nor
  a pricing change regress a session. _Rejected:_ a `plan` field in `user.additionalFields`
  (billing data on the identity table, and a column to remove later); the `admin` plugin's `role`
  (an authorization concept overloaded with a commercial one); `@better-auth/stripe` for now (it
  picks the provider before any payment exists); one `profile` table for settings and plan
  (different writers and owners). _Reopen when:_ a real payment provider does not fit behind the
  port, which says the port was wrong, not the split from auth.
- **The provider stays open and `manual` is a first-class provider.** Postgres and Convex
  repositories exist; the provider column allows `stripe` and `autumn`, and a hand-granted row
  coexists with provider rows. Autumn is deliberately not rejected: it is queried live, so choosing
  it replaces the repository. _Reopen when:_ a payment provider is chosen.
- **The desktop asks for the plan in a second request.** `GET /me/entitlements` runs beside
  `get-session` and is cached in the same on-disk envelope, so a network failure never downgrades
  an account. _Rejected:_ the plan inside the session payload (ties billing to the auth
  lifecycle). _Reopen when:_ the extra round-trip at startup is measured and matters.
- **One current row per user plus an append-only history.** `subscriptions` stays one row per user,
  what permissions read; `subscriptionEvents` records each manual grant, renewal or removal with
  source, plan, months and period, in the same mutation, and is deleted with the account. A lapse
  writes no event. _Rejected:_ several period rows per user (changes every reader); counters or no
  history (loses the dates and how). _Reopen when:_ payments need record retention, or multi-seat
  plans need more than one current row.

## Single source of truth

| What                                                                      | Where                                                                                         |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Plan table (`PLANS`, ids, display-name keys, capacity, per-file limits)   | `packages/domain/src/constants/plans.ts`                                                      |
| Per-file caps and byte formatting                                         | `packages/domain/src/constants/cloud-limits.ts`                                               |
| Plan → entitlements rule (`deriveEntitlements`)                           | `packages/domain/src/schemas/subscription.ts`                                                 |
| API (`GET /me/entitlements`, `GET /me/storage`)                           | `apps/server-hono/src/modules/me/me.router.ts`                                                |
| Copy values (`{freeCapacity}`, `{proCapacity}`, `{expansionCapacity}`, …) | `planCopyValues()` in `plans.ts`, passed to `t(...)` by the desktop and web                   |
| Plan display name (`PLANS[plan].nameKey`)                                 | Desktop Cloud card; the Cloud web app's storage line and first-visit welcome                  |
| Desktop offline fallback (`FREE_ENTITLEMENTS`, a literal for the preload) | `apps/kaipu-record/src/shared/entitlements.ts`, pinned to `PLANS.free` by its test            |
| Legal text (Cloud terms, rendered verbatim)                               | `packages/i18n/messages/*.json` → `legal.cloud`, pinned to the plan table by `plan-copy.test` |

Tests that pin the numbers: `plans.test.ts` and `subscription.test.ts` (domain),
`entitlements.test.ts` (application), `me.router.test.ts` (server, Free verified = 250 MB),
`plan-copy.test.ts` (i18n), `entitlements.test.ts` (desktop shared).

## Related

- [Pro mode — entitlements conditions](/features/pro-mode/) — how a plan is granted, the
  offline model and the manual grant command.
- [Cloud trial and approval](/specs/2026-09-15-cloud-trial-and-approval/) — the access states
  and the expansion flow.
