---
title: Shared UI and StyleX styling
description: How desktop and web share one StyleX component package over generated typed tokens, why that package takes no dependencies, and what is still on CSS Modules.
lastVerified: 2026-12-11
paths:
  - packages/ui
  - packages/tokens
  - apps/kaipu-record/electron.vite.config.ts
  - apps/kaipu-record/babel.config.cjs
  - apps/kaipu-record/src/renderer/src/ui
  - apps/web-hono/vite.config.ts
  - apps/web-hono/postcss.config.cjs
  - apps/web-hono/babel.config.cjs
---

## What it does

`@kaipu/ui` holds the product components that more than one surface renders (button, card, row,
modal, popover, toast list, the sidebar rail, the source picker and others). The desktop renderer
consumes them in dozens of files; the web has only a dev probe route today. They are styled with
StyleX over typed token references generated from `@kaipu/tokens`, so a misspelled token is a
compile error instead of an element that renders nothing.

## How it works

1. `@kaipu/tokens` generates three outputs from one typed source: unprefixed CSS custom properties
   (desktop), `--kaipu-*` prefixed ones (web) and a StyleX file with `defineVars` plus a
   `createTheme` for light. Each surface applies the theme at its own themed root.
2. `@kaipu/ui` is source-exported (no build step). The consuming app compiles the StyleX: the
   desktop and the web each register the StyleX plugin in their Vite config and a PostCSS scanner
   that writes every atomic class from the included sources into one sheet.
3. `atoms/` are components that import no other component of the package and hold no state.
   `molecules/` compose atoms or keep presentation state (the modal's focus and dismissal, the
   popover, the rail).
4. A surface wraps a shared component in a thin container that resolves the text, navigates and
   fetches, then passes plain props down. The desktop's toast host in the renderer `ui/` folder is
   the example.
5. Consumers restyle a component through `style?: StyleXStyles`, merged by StyleX.
6. Desktop CSS Modules that nothing shares stay as they are; the web's own app code is StyleX or the
   landing's CSS Modules. Tailwind and shadcn are gone from the apps.

## Contracts

- **One set of StyleX options everywhere:** the inline plugin, the PostCSS scanner and the test
  config must agree. They pin `dev` to false together; flipping it in one place gives different
  class names in dev than the sheet contains, and dev renders unstyled while production works.
- **The scanner reads StyleX sources only:** its include globs must not match generated TypeScript
  such as the route tree, and it needs each app's `babel.config.cjs` (that file exists only for the
  scanner; the React transform never reads it).
- **The token import specifier ends in `.stylex`**, and the generated file is a subpath export of
  `@kaipu/tokens`.
- **`@kaipu/ui` imports only React, StyleX, the generated tokens and itself:** no router,
  `@kaipu/i18n`, `window.electronAPI`, `@kaipu/domain`, repository or fetcher.

## Decisions

- **StyleX is the styling system for shared and new UI on desktop and web:** the landing and the
  desktop had never adopted Tailwind, and the same token existed under three spellings. _Rejected:_
  Tailwind everywhere (migrates the two surfaces that already agree); keeping CSS Modules and
  sharing only tokens (cannot share components); a big-bang migration of two Vite pipelines on
  community-held tooling. _Reopen when:_ the official StyleX Vite pieces break with no fix in a
  release cycle.
- **Tokens are typed and generated, with literal values:** an undefined `var()` silently unsets the
  declaration, which already hid a button on screen. The CSS flavors keep being generated for every
  existing `var()` consumer and retire with the last one.
- **Shared components never translate, route or fetch; labels arrive as props:** the desktop and the
  landing hold the same strings under different i18n namespaces, and each surface runs a different
  router, so a self-translating or self-navigating component breaks one of them. _Rejected:_
  moving the desktop components as they are (the web cannot mount them); hand-syncing two
  implementations. _Reopen when:_ a component needs so many label props that the list stops it
  being reused; then pass one resolved strings object.
- **Atoms and molecules are split by a mechanical rule, not by taxonomy:** the atom/molecule border
  otherwise gets argued in every review. The complete product window would go in `shell/`, not
  `organisms/` (Not built). _Rejected:_ a flat `components/` folder, as shadcn and MUI use. _Reopen
  when:_ the rule stops settling where a component belongs.
- **Overrides are StyleX styles, never a `className`:** the classes are generated and atomic, so a
  string cannot win the cascade predictably. The one `className` in the package is the rail's
  link-render argument, which goes to the surface's own link element.
- **Desktop CSS Modules that nothing shares migrate opportunistically or not at all:** the desktop
  renderer still has about 180 of them, and the desktop `Select` is still Radix. The landing's CSS
  Modules on the web are the other open stage.

## Gotchas

- **Nothing enforces the dependency boundary.** There is no lint rule or CI check. The tripwire is
  the package's test setup, a few lines with no stubs; the renderer's equivalent needs about 150
  lines. If that file grows stubs, an import crossed the line.
- **The landing still hand-draws its sidebar and capture widget** instead of importing the shared
  ones, so the original goal of one shared shell is not met yet. A route-level comment in the web
  root claiming the product shot renders `@kaipu/ui` is ahead of the code.
- **`packages/web-ui` is dead weight.** It is the last place Tailwind and shadcn exist and nothing
  imports it; the dated migration state is in the [StyleX migration backlog](/backlog/stylex-migration/).
- **One StyleX sheet serves every web route**, because the scanner writes every included source
  into it.
