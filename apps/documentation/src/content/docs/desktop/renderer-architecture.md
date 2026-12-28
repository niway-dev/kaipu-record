---
title: Renderer Architecture
description: How the kaipu-record renderer is organized — one entry for every window, the hash router, pages, features, shell and shared UI, and the conventions that keep it consistent.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/renderer/src/main.tsx
  - apps/kaipu-record/src/renderer/src/window-kind.ts
  - apps/kaipu-record/src/renderer/src/app/router.tsx
  - apps/kaipu-record/src/renderer/src/shell
  - apps/kaipu-record/src/renderer/src/pages
  - apps/kaipu-record/src/renderer/src/features
  - apps/kaipu-record/src/renderer/src/ui
  - apps/kaipu-record/src/renderer/src/assets/base.css
  - apps/kaipu-record/src/shared/ui-map.ts
  - packages/ui/src
  - packages/tokens/src
---

## What it does

The renderer draws everything the user sees: the main window (record, library, editors, settings)
and the small floating windows (tray panel, control bar, camera bubble, capture overlay, recording
shade, capture toast, ready card). It is one React app with one HTML entry.

## How it works

1. `main.tsx` resolves the query string with `windowKindFromSearch` and mounts that window's root; no
   query means the full app. Floating windows are transparent and forward their crashes to main.
2. `app/router.tsx` is a hash router. `AppRoot` wraps every route and stays mounted; `AppShell`
   (sidebar and content) holds the regular pages, and sign-in sits beside it, full window.
3. Code is layered: `pages/<page>` composes a screen, `features/<feature>` holds its blocks and
   logic, `shell/` is the app layout, `lib/` cross-feature helpers, `ui/` the desktop's containers
   around shared components.
4. Product components shared with the web live in `@kaipu/ui`; tokens come from `@kaipu/tokens`
   ([shared UI and StyleX](/features/shared-ui/)).
5. State that several windows show lives in main and is read through the preload bridge; each window
   is its own JavaScript instance.

## Contracts

- **`AppRoot` owns what must survive navigation:** global hotkey and tray requests, the
  recording-finished navigation, hand-offs from the floating windows, the version gate and update
  banner. `notifyReady` stays the last effect, so main sends nothing before the listeners exist.
- **A workspace switch remounts the pages** (`Outlet` keyed by the workspace epoch): page state never
  outlives its workspace.
- **Settings are read through one store per window**
  ([renderer settings store](/desktop/renderer-settings-store/)).
- **The recorder runs in the main window only,** as a module singleton outside React. The tray panel
  asks main for the record selector and controls the take through main.
- **New screens, areas and states are registered in `shared/ui-map.ts`,** each area root spreads
  `uiArea()`, and each gets a catalog state ([UI state catalog](/features/ui-state-catalog/)).
- **Framework entry points keep their names:** `main.tsx`, `preload/index.ts` and `index.d.ts`,
  `main/index.ts`, `env.d.ts`, the config files.

## Decisions

- **One entry with a query per window:** all windows share one build, one set of providers and one
  token sheet. _Rejected:_ an HTML entry per window. _Reopen when:_ the shared bundle makes a floating
  window measurably slow to show.
- **Hash routing:** the packaged renderer loads from `file://`, where path routing breaks. _Rejected:_
  a browser router. _Reopen when:_ the renderer is served from a custom scheme that resolves paths.
- **Pages compose, features own the markup and logic:** a page stays readable, and a block used by
  two windows has one home. _Rejected:_ self-contained pages. _Reopen when:_ the boundary stops
  settling where code goes.
- **CSS Modules for desktop-only UI, `@kaipu/ui` with StyleX for shared and new components,** both on
  the same tokens. _Rejected:_ a big-bang restyle. _Reopen when:_ the signal in the shared UI doc is met.
- **Variants are `data-*` attributes and CSS custom properties, composed with `cx()`:** state stays
  in CSS. _Rejected:_ `styles[variant]` lookups and appended `*Active` classes. _Reopen when:_ a
  component's variants move to StyleX.
- **Reference apps give the design, never the source:** they are similarity-checked and known to carry
  copied code, so verbatim porting imports it. _Rejected:_ porting their components or CSS.
  _Reopen when:_ a reference's license permits reuse.

## Gotchas

- **Windows share code, not memory:** a module-level store exists once per window and can disagree
  unless main broadcasts the value.
- **Errors are caught on the `AppRoot` route** (`errorElement`), so a render error replaces the whole
  window; the `*` route shows an in-shell 404.
- **No hardcoded colors:** use token variables. An undefined `var()` silently drops the declaration.
- **Scrollbars are styled globally** in `assets/base.css`; add `scrollbar-gutter: stable` where one
  must not overlap content.
- **Primary buttons share `--glow-accent`;** do not redefine the shadow per component.
- **The layering is not strict:** a few features still import from `pages/`; do not add more.
