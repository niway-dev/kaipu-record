---
title: "Step 09: the desktop app understands servers with no cap"
description: "Convex backend plan (ephemeral): null capacity in the desktop's uploads, caches and storage screens."
sidebar:
  order: 9
---

**Branch:** `feat/desktop-unlimited-capacity`, bottom of the Desktop stack, from `main` · **Depends on:** step 04
merged.

## Goal

A self-hosted server answers `capacityBytes: null` and `availableBytes: null`, meaning "no cap". The desktop app must
upload to it and show it correctly.

Do this before any other desktop step. In JavaScript `needed > null` is `true`, so today's comparison in
`upload-runner.ts` would refuse every upload on such a server, and `??` defaults would show a 250 MB limit that does
not exist.

## Where

All under `apps/kaipu-record/src`:

| File                                                                                | Problem to fix                                          |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `main/cloud/transfers/upload-runner.ts:346-351`                                     | Compares the needed bytes with the available bytes      |
| `main/cloud/storage-client.ts:7-50`                                                 | Parses capacity as a number                             |
| `main/services/auth-client.ts:78`                                                   | Defaults `cloudStorageBytes` to the free plan with `??` |
| `shared/cloud-transfers-selectors.ts:69-84`                                         | Computes the remaining space                            |
| `shared/types/cloud-storage.ts:6`                                                   | Type                                                    |
| `renderer/src/features/storage-cloud/capacity-card.tsx`, `dev-storage-simulator.ts` | Bar, percentage                                         |
| the sweep's `sweep-logic.ts:97-101`                                                 | "Frees X of Y"                                          |
| the transfers' `quota-bar.tsx:153`                                                  | Bar, "full" state                                       |

Then search for others:

```bash
git grep -nE "capacityBytes|availableBytes|cloudStorageBytes" -- apps/kaipu-record/src
```

List every hit in the pull request as changed, or safe with the reason.

## Rules

- `null` is no cap. `0` is a cap of zero. A **missing** field is an invalid answer: treat it as "unknown", as the code
  does today when the request fails. Do not turn it into `null`.
- Prefer one helper for the comparison (`fitsIn(needed, available)`) next to `capacity-view` in the domain package. For
  code in `src/shared/**`, which must not import values from a workspace package, keep a local copy and a test that
  compares the two.
- With no cap: show the space used; no bar, no percentage, no "almost full" notice, no upgrade link.
- The server still refuses files above 1 GB. That message does not change.

## Exemplars

`packages/domain/src/capacity/capacity-view.ts:47` after step 04, and
`apps/kaipu-record/src/renderer/src/features/storage-cloud/capacity-card.test.tsx`.

## Boundaries

No server selection, no sign-in change, no new screen. A server with a cap looks exactly as it does today.

## Verification

```bash
bun run --filter kaipu-record test && bun run --filter kaipu-record check-types
bun run verify
```

Tests: with `null`, an upload starts and no "full" state appears; with `0`, it is refused; with a missing field, the
"unknown" state appears.

Add catalog states for "no cap" to `ui-catalog/catalog/cloud.ts` and the areas' states in `src/shared/ui-map.ts`.

## Evidence

Captures of the storage card, the quota bar and the sweep, with a cap (unchanged) and without. The classified search
output.
