---
title: Workspace directory API
description: Why the account's workspace directory is keyed, scoped, written and capped the way it is on the server side.
---

The API behind ADR 0072, "the account keeps an optional directory of workspace references"
(it lands with the design pull request, so it is not linked from here yet): five routes under `/api/v1/workspace-directory` that keep an optional list of workspace
references for the signed-in user. Code comments point here instead of carrying the reasoning.

## Key and cascade

The primary key is `(user_id, workspace_id)`. A workspace id is a UUID generated on one machine,
so a stranger who learns it can only create a row inside their own account; it never reaches
another user's row. Rows reference the user with `ON DELETE CASCADE`, so deleting an account
removes its directory, like the cloud tables.

## Scoping

Every repository method takes `userId` first and filters by it. The handlers read the user id
from the session (`authMiddleware`), never from the request. The workspace id in the URL is only a
key inside that user's rows. For another user's id, PATCH and the delete of a `seenOn` line
answer 404 as if the entry did not exist, DELETE of an entry succeeds without touching anything
(it is idempotent), and PUT creates a row in the caller's own account.

## The flag

The server has no feature-flag evaluation. The desktop gates the feature behind the
`workspace-directory` release flag and never calls these routes while it is off. The routes stay
live for any signed-in user.

## `seenOn` is compare-and-set

The database client is `neon-http`, which has no interactive transactions. A `seenOn` change
reads the line list, computes the new list, and updates only where the stored list still equals
what was read. A lost race retries, up to five attempts, then fails with "kept changing; try
again". Two machines refreshing at once therefore both land.

When a PATCH carries `seenOn` together with scalar fields (`name`, `color`, ...), the scalar
fields go in the same compare-and-set update. A failed refresh then changes nothing, instead of
renaming the entry and rejecting the request.

## The entry cap is soft

A user may have at most 100 entries (`DIRECTORY_MAX_ENTRIES`). The check counts rows, then
inserts, as two separate calls with no transaction, so two simultaneous first publishes can both
pass at 99 and leave 101 rows. That is accepted: the cap guards against runaway clients, not
against a precise quota. The `seenOn` list is different: `mergeSeenOn` truncates it to 20 lines
on every write, so that cap is exact.

## The server stamps `lastSeenAt`

The client sends an installation id and a label, never a timestamp. A machine with a wrong clock
would otherwise sort its line above or below the others; the server's clock orders every line.

## Router tests use an in-memory twin

The router tests run the real `authMiddleware`, contract validation and handlers. There is no
database in unit tests, so the repository is replaced by an in-memory twin keyed like the table.
The twin re-implements the cap and the scoping, which means it proves the routes and not the
SQL; the `infra-db` integration suite covers the SQL.
