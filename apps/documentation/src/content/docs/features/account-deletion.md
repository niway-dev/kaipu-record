---
title: Account deletion
description: "Deleting a Kaipu Cloud account: a seven-day grace period, restore, and what is removed when it ends."
lastVerified: 2027-01-02
paths:
  - apps/cloud/convex/accountDeletion.ts
  - apps/cloud/convex/lib/api/account.ts
  - apps/cloud/convex/lib/api/context.ts
  - apps/cloud/src/components/account/danger-zone.tsx
  - apps/cloud/src/components/account/deletion-gate.tsx
  - packages/api-contract/src/account.contract.ts
  - packages/domain/src/constants/account-deletion.ts
---

# Account deletion

## What it does

From the account page of the Cloud web app, a user asks for their account to be deleted by
typing their email (and password, if they have one). The account is deactivated at once, signed
out everywhere and emailed the date. Seven days later it is deleted with its cloud files, and a
last email confirms it. Signing in before that date and pressing **Restore** keeps everything.
Recordings and screenshots on the user's computer are never touched.

## How it works

| Route (`/api/v1`)                   | What it answers                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /me/account-deletion`          | `active`, or `scheduled` with both dates.                                             |
| `POST /me/account-deletion`         | Schedules it. Needs a sign-in from the last 24 hours, else `403` `session-not-fresh`. |
| `POST /me/account-deletion/restore` | Cancels it.                                                                           |

While an account is scheduled, those three routes are the only private ones that answer; every
other one refuses with `403` and `data.kind: "account-deletion-scheduled"`. Sign-in still works,
so that Restore can be reached. The web app shows the Restore screen in place of every page.

An hourly job deletes the accounts that are due, ten per run, each in one transaction that
re-reads the schedule. Deleting goes through Better Auth, whose delete trigger removes the app
rows and queues the storage purge.

A server with no email provider skips both emails and behaves the same otherwise.

An operator can also delete an account from the [ops panel](/features/ops-panel/). That one is
immediate: `deleteNow` runs the same delete trigger, with no grace period, no Restore and no email.
Repeating it on an account that is gone does nothing.

## Decisions

- **Deletion waits seven days and can be undone.** A mistake or a stolen session is recoverable,
  and the cloud files are the only copy some users have. Rejected: deleting at once. Reopen when:
  a legal or store requirement asks for immediate deletion. An operator's delete does not wait:
  see the [ops panel decisions](/features/ops-panel/#decisions).
- **The password is proved by signing in from the page; the route only asks for a recent
  sign-in.** One rule covers password and Google-only accounts. Rejected: sending the password to
  the deletion route. Reopen when: a client other than our web app offers deletion.
- **A blocked email stays blocked after the account deletes itself.** Otherwise deleting and
  signing up again lifts a block. Rejected: forgetting every access rule, as an operator's delete
  does. Reopen when: blocks move off the email address.
- **The routes live in their own contract (`accountContract`).** The legacy server implements the
  shared contract and does not offer this. Rejected: a stub there. Reopen when: the legacy server
  is removed.

## Gotchas

- Asking signs the caller out too, so no page can offer Restore right after the request: it asks
  to sign in again.
- A new private route must use `authMiddleware`. `sessionMiddleware` lets a scheduled account in.
- The desktop app is signed out by the request. Signed in again during the grace period, its cloud
  calls are refused until the account is restored.
