---
title: Pro mode — entitlements conditions
description: When an account counts as pro, what that grants, how the desktop keeps the answer offline, and how an operator grants or revokes it by hand.
lastVerified: 2026-12-30
paths:
  - packages/domain/src/schemas/subscription.ts
  - packages/domain/src/constants/plans.ts
  - packages/application/src/entitlements
  - packages/infra-db/src/schema/subscription.ts
  - packages/infra-db/src/repositories/subscription.repository.ts
  - packages/infra-db/src/repositories/manual-plan-grant.repository.ts
  - apps/cloud/convex/schema.ts
  - apps/cloud/convex/subscriptions.ts
  - apps/cloud/convex/lib/subscriptionRows.ts
  - apps/cloud/convex/lib/opsRoutes.ts
  - apps/server-hono/src/modules/me
  - apps/server-hono/scripts/plan.ts
  - apps/kaipu-record/src/shared/entitlements.ts
  - apps/kaipu-record/src/main/services/auth-client.ts
  - apps/kaipu-record/src/main/infrastructure/auth-store.ts
---

## What it does

An account's plan is `free` or `pro`, and the server derives from it what the account may do. Today
`pro` raises the cloud capacity; an operator gives or removes it from ops (People) or `convex run`
because there is no billing yet. Plan contents and limits are in
[Plans — Free and Pro](/features/plans/). Local recording and export have no watermark on any plan:
the "Made with Kaipu" badge is an opt-in setting (`showBrandBadge`).

## How it works

1. A `subscription` row, or no row, goes into `deriveEntitlements(subscription, now, inputs)`.
2. `GET /api/v1/me/entitlements` returns the result, plus `userId` and `admin` for
   [Admin mode](/features/admin-mode/). Cloud upload intents and `GET /me/storage` use the same rule.
3. `subscriptionEvents` records every manual change (granted, renewed, removed) with its source,
   plan, months, period and optional note; permissions never read it.
4. The desktop main process fetches the entitlements at sign-in and on each successful session
   check, and stores them in the encrypted session file beside the token. There is no push and no
   background sync.
5. A failed fetch keeps the stored copy. With the server unreachable the status is `unknown`, still
   carrying that copy.
6. A new sign-in starts from free and then fetches. Sign-out, or a session the server says is gone,
   deletes the stored copy.

## Contracts

| Subscription row                                    | `watermarkRemoval` | `cloudStorageBytes` |
| --------------------------------------------------- | ------------------ | ------------------- |
| None                                                | `false`            | Free capacity       |
| `pro`, `active`, no period end or one in the future | `true`             | Pro capacity        |
| `pro`, `active`, period end now or past             | `false`            | Free capacity       |
| `pro`, `canceled` or `past_due`                     | `false`            | Free capacity       |
| `free`, any status                                  | `false`            | Free capacity       |

- `cloudUploads` follows email verification only, never the row.
- A lapsed row still reports `plan: pro`, so the UI can explain it. `plan` and `status` are display
  data; only `features` is a permission.
- `watermarkRemoval` is still on the wire but no desktop feature reads it.
- The table is for a server that enforces both limits, as `apps/server-hono` does. `apps/cloud` turns
  them on with `PLANS_ENFORCED` and `STORAGE_QUOTA_ENFORCED`: without the first every account gets
  the pro row, and without the second `cloudStorageBytes` is `null`, no cap.
- One current `subscriptions` row per user (`userId` unique) is what permissions read.
  `subscriptionEvents` is append-only history (kind, source, plan, optional months, periodStart,
  periodEnd, 200-character note, createdAt), written in the same mutation as the row and never read
  to decide a permission. A lapse writes no event; removal deletes the row and keeps the `revoked`
  event; account deletion deletes its history.

### Grant or revoke by hand

On Kaipu Cloud the operator uses **ops → People**: give Pro for 1 to 36 UTC calendar months (clamped
to the month's last day) or with no end date (`months: null`), extend, remove, and read the history.
Extending a plan still in force starts at its current end, or now with no end date; anything else
starts now. Ops writes check `updatedAt` and answer `changed` on mismatch; commands pass no expected
value. Rows owned by `stripe` or `autumn` are refused. Granting or extending an account already Pro
with no end date writes nothing (`open_ended`); a grant with no end date otherwise writes the row and
an event. With `months`, the command refuses that open-ended case (revoke first); without `months`,
it stays harmless.

From `apps/cloud`, the same write path is reachable with `convex run` (`months` omitted means no end
date; `source` is `command`):

```bash
npx convex run subscriptions:grantManual '{"email":"ana@example.com"}'
npx convex run subscriptions:grantManual '{"email":"ana@example.com","months":3}'
npx convex run subscriptions:revokeManual '{"email":"ana@example.com"}'
```

The account must already exist. The old self-hosted `bun run plan show|grant|revoke <email>`
(`apps/server-hono/scripts/plan.ts`) writes Postgres directly with no history; to try lapsed cases,
edit `status` or `current_period_end` in `bun run db:studio` and restart the app.

## Decisions

- **The grant rule lives only in `deriveEntitlements` (domain):** one place to audit; the API and
  the desktop forward or call it. _Rejected:_ a copy of the rule per consumer.
  _Reopen when:_ a client must decide a permission without an answer from the server.
- **Permissions are a `features` map, separate from the plan name:** a future metered feature is an
  added key. _Rejected:_ an `isPro` boolean or checks on `plan === "pro"`. _Reopen when:_ the map
  cannot express a permission, such as a balance that needs its own request.
- **The offline copy has no expiry of its own:** only a successful fetch replaces it and only the end
  of the session clears it, so a network failure never downgrades an account. The server enforces
  cloud capacity. _Rejected:_ a "valid for N days" window. _Reopen when:_ the desktop gates a local
  paid feature, which would also need `currentPeriodEnd` checked on the device.
- **Manual grants on Kaipu Cloud go through ops or the internal Convex commands:** one write path
  in `apps/cloud/convex/subscriptions.ts` serves `grantPlan`/`revokePlan` and
  `grantManual`/`revokeManual`, writing the current row and its history event in one mutation, with
  months or no end date. _Rejected:_ an operator script writing SQL directly, or logging only in the
  ops route (a command would leave a hole in the history). _Reopen when:_ a payment provider is
  chosen, or a second operator needs the history to name who gave it.

Why billing is apart from auth is decided in [plans](/features/plans/#decisions).

## Gotchas

- A plan changed while the app is open appears only at the next session check.
- The offline copy keeps a lapsed plan's features until the server answers again: the desktop does
  not check `currentPeriodEnd` itself.
- `getEntitlements` in the desktop rejects on a network error or a non-2xx on purpose. Catching it
  lower down and returning free would overwrite the stored plan.
