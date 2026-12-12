---
title: UI state catalog
description: On-demand screenshots of every desktop screen, area and state, taken from the real Electron app on the Mac mini and published to a private repository.
---

# UI state catalog

> **Status: 🟢 Ready to validate.** Implemented by the NIW2-628 / NIW2-629 / NIW2-630 stack; the
> PRs are pending review and the catalog has not been recounted for a release yet. The private
> catalog repository `niway-dev/kaipu-ui-catalog` exists (created 2026-11-04) and holds the runs
> published from this stack's branches; `bun run ui-catalog:status` names the latest.

## What it is

- A typed UI map (`src/shared/ui-map.ts`) declares every screen, area and state of the desktop app.
- A catalog (`apps/kaipu-record/ui-catalog/catalog/`) says, as data, how to reach each state in the real app.
- A run launches the built Electron app on the Mac mini, walks the catalog and shoots every state,
  then writes the images, a `manifest.json` and a generated `README.md`. Published, each
  version gets its own folder (`versions/<version>/`, one page per screen, a list of what
  could not be captured and what to do) under a root index; see the [UI state catalog](/features/ui-state-catalog/) feature doc.
- A deny-list lint checks the seed, the descriptions and the generated text before anything leaves
  the machine, and lists the images that embed real screen content for a look by eye.
- Publish copies one run into the private catalog repository as a single commit; status says
  whether the catalog is behind the newest `desktop-v*` release.

## Commands

Run from `apps/kaipu-record`. Electron starts only on the mini, never on the owner's machine.

| Command                                                 | What it does                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `bun run ui-catalog:remote [--sha] [--only] [--twice]`  | Runs the catalog on the mini and copies the output to `.evidence/ui-catalog/`.       |
| `bun run ui-catalog:lint [<output dir>]`                | Deny-list scan; prints the review-by-eye list.                                       |
| `bun run ui-catalog:publish [<dir>] [--push] [--force]` | Lints, then makes one commit in a temp clone of the catalog repository.              |
| `bun run ui-catalog:status [--remote <url>]`            | Last recount, `current` or `behind desktop-vX.Y.Z`. Also printed by `bun run setup`. |

Recounting after a release is a manual step of the desktop release; see
[CI/CD pipelines](/deployment/ci-cd-pipelines). No workflow touches the catalog.

## Links

- Spec: [UI state catalog design](/specs/2026-11-04-ui-state-catalog-design)
- Feature doc: [UI state catalog](/features/ui-state-catalog/) (the driver, the image storage and
  the UI map)
- Writing a screen's catalog: `apps/kaipu-record/ui-catalog/catalog/README.md`

## Before it counts as done

1. Recount at the next desktop release, then fold this page into a `desktop/` reference doc.
2. A state marked `unpublished` (today `record/source-picker-windows`, which shows the runner's real
   open windows) is shot locally and never published; its README row says why.
