---
title: "Technical debt: the open IOUs"
description: Debts left deliberately during the StyleX migration and earlier work — each with the evidence that found it, what it costs today, and the condition that closes it.
---

# Technical debt: the open IOUs

**Status: 🔵 Open ledger** (started 2026-10-03). Every entry here was a conscious
choice to leave something undone, not an oversight discovered later. Each says
what it costs **now**, because a debt whose cost is zero is not a debt — it is a
preference, and preferences do not belong on this page.

Close an entry by deleting it and noting the change where the fix lands.

## The token layer

### The `transition` token cannot be used by StyleX

`base.ts` defines `transition: "150ms ease"` and `transition-slow: "250ms ease"`
— CSS **shorthands**. No longhand accepts them, so every migrated component
splits them by hand into `transitionDuration` and `transitionTimingFunction`
with the literal values repeated.

_Cost today:_ nine components now carry `"150ms"` and `"ease"` inline. Changing
the app's motion speed means editing nine files instead of one token.

_Closes when:_ the token layer exposes duration and easing separately. The CSS
flavors can keep emitting the shorthand for their existing `var()` consumers.

## Styling migration

### Select is the last component on CSS Modules

Not for lack of trying, and the reason generalises:
`apps/kaipu-record/src/renderer/src/ui/select.tsx` carries the long version.
Radix publishes state through data attributes (`[data-state="open"]`,
`[data-highlighted]`, `[data-disabled]`), the stylesheet reacts to them through
a descendant selector, and it consumes Radix's injected
`--radix-select-trigger-width`. StyleX has no attribute selectors and no
descendant selectors.

_Cost today:_ none visible. One component on the old system, fully working.

_Closes when:_ stage 4 settles which headless library both surfaces share — the
desktop uses Radix only here, the web runs `@base-ui/react` — and that rebuild
lifts the open/highlight state into React.

### The web ships one StyleX sheet for every route

Found 2026-10-28 while measuring `kaipu.app`. `@stylexjs/postcss-plugin` writes
every atomic from every included source into the one `stylex-*.css` the root
stylesheet pulls in: 973 rules, 56.3 KB raw, 10.9 KB gzip on the home, which
renders none of the dashboard, auth or roadmap styles inside it. The home is one
of five render-blocking stylesheets (163.5 KB raw, 32.8 KB gzip together).

_Cost today:_ about 11 KB gzip on first paint that the home does not use, out of
33 KB of CSS. Not measured against first paint.

_Closes when:_ the sheet is split per route (one `@stylex;` entry per route
group, or the scanner's `include` narrowed per entry) and first paint is
measured before and after. If the measurement shows no change, close it as
"measured, not worth it" instead.

### The two surfaces hold different majors of the same libraries

`lucide-react` is `^1.18.0` on the desktop and `^0.525.0` on the web.

_Cost today:_ a shared component cannot import an icon; `SearchInput` takes one
as a prop. Workable, and arguably better, but it is a constraint nobody chose.

_Closes when:_ the versions converge, or never — the prop is a reasonable
permanent answer.

### The legal pages flip theme after hydration for light-theme visitors

Found 2026-12-02 while removing Tailwind from `apps/web-hono`. Pre-existing, not caused by
that removal. The legal pages render through `PublicShell`, whose wrapper takes
`data-theme` from `useLandingTheme()`. That hook reads the `kaipu-theme` key in
`localStorage`. The server cannot read `localStorage`, so the server HTML renders the
wrapper dark. A visitor who picked light sees the wrapper switch after hydration. The
`html` and `body` background already follows the theme cookie, so only the wrapper flips.

_Cost today:_ a visible flash of the dark palette on the legal pages for light-theme
visitors, for as long as hydration takes. Not measured.

_Closes when:_ the wrapper reads its theme from the same cookie the server reads for
`html` and `body`, so the server HTML already carries the right `data-theme`.

### Keyboard focus shows the browser's default ring on elements without their own outline

Found 2026-12-02. The `@kaipu/web-ui` base layer (`packages/web-ui/src/styles.css`, via
Tailwind) set `outline-color` on every element, so any focused element got the app's
tinted ring. The app's own base stylesheet (`src/styles/base.css`) sets no outline, so an
element without its own `outline` now shows the browser's default focus ring. Elements
that set their own `:focus-visible` outline are unaffected.

_Cost today:_ keyboard users see a different focus ring on those elements. Not checked in
a browser.

_Closes when:_ `base.css` gives `:focus-visible` an app-owned outline, or the decision to
keep the browser default is recorded here as accepted.

## Infrastructure

### Cloudflare Access was disabled for a measurement and never confirmed back on

The web vitals runs need Access off on the worker's preview URLs, because
Lighthouse is an unauthenticated client and otherwise measures the login page.
It was turned off for the measurement on 2026-10-01 and again on 2026-10-02.
**Neither re-enable was confirmed.**

_Cost today:_ unknown, and that is the problem — if it is still off, the preview
URLs are open to anyone holding one.

_Closes when:_ someone checks the Cloudflare dashboard. This is the one entry
here that cannot be checked from the repository.

### A git worktree lives inside the repository

`.claude/worktrees/launch-video` is a checkout of `feat/launch-video`. It is
gitignored and excluded from oxfmt and oxlint now, but it was previously
doubling the formatter's file count and failing the push gate on files committed
to another branch.

_Cost today:_ none, now that the tooling ignores it.

_Closes when:_ that branch ships and the worktree is removed, or never — the
ignores make it harmless.
