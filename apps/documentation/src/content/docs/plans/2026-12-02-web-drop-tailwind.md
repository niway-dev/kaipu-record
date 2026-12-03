---
title: Web drops Tailwind (StyleX stage 4 for web-hono)
description: Working plan to move the last Tailwind utilities in apps/web-hono to StyleX, delete the dead shadcn shell, replace Tailwind's global reset, and remove Tailwind and @kaipu/web-ui from the web app.
---

# Web drops Tailwind (StyleX stage 4 for web-hono)

**Status: 🟡 In progress · 2026-12-02.** Working document. The PR that ships this
work links it, and that same PR deletes it.

## Summary

`apps/web-hono` still runs the Tailwind v4 plugin. Fourteen components use
utility classes, and `src/index.css` pulls in `@kaipu/web-ui/styles.css`, which
is Tailwind **source** compiled by the app's plugin. It brings Preflight (the
global reset), the shadcn color variables and `tw-animate-css`. Half of the
remaining code is dead: `AppShell`, `Header`, `UserMenu` and `OAuthErrorAlert`
have no production caller. This plan ports the live remainder to StyleX, deletes
the dead shell, replaces the reset with a small app-owned stylesheet, and removes
Tailwind, shadcn and `@kaipu/web-ui` from the web app. It finishes stage 4 of the
[StyleX shared styling ADR](../architecture/decisions/0008-stylex-shared-styling/)
for the web. The landing's CSS Modules stay as they are.

### Decisions

| Decision                                                                                                                  | Why                                                                                                                                                                                                                                | ADR               |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Delete `AppShell`, `Header`, `UserMenu`, `OAuthErrorAlert`, their tests and `lib/utils.ts` (`cn`) instead of porting them | No production caller: auth renders its own `ErrorBanner`, the dashboard owns its shell and sign-out. Porting dead code costs a Base UI menu and an Alert we do not need                                                            | none              |
| Port each live utility to a local `stylex.create` in the same file; no new `@kaipu/ui` component                          | Every remaining use is page chrome used once (legal nav, footer, loader). Shared UI grows only when a second consumer appears ([shared UI takes no dependencies](../architecture/decisions/0009-shared-ui-takes-no-dependencies/)) | reuses 0008, 0009 |
| Keep `var(--kaipu-*)` references as they are in the legal chrome                                                          | `PublicShell` switches theme by setting `data-theme` on a wrapper, which changes CSS variables. The generated StyleX token literals do not follow that switch                                                                      | reuses 0008       |
| Replace Preflight with `src/styles/base.css`, plain CSS in a low-priority `@layer base`                                   | A reset is global element styling, which StyleX does not do. A layer keeps it below StyleX atomics and the landing's `@layer kaipu-landing`                                                                                        | none              |
| Hover styles gate on `@media (hover: hover)` where Tailwind did                                                           | Tailwind v4 `hover:` already does this; parity on touch devices                                                                                                                                                                    | none              |
| One PR, one commit per unit                                                                                               | Units 1–3 are invisible on their own; the risk sits in unit 5, and it only makes sense together with them. No stack needed                                                                                                         | none              |

### Owner answers (2026-12-02)

1. **Legal page and toast colors point at the `--kaipu-*` tokens** from
   `@kaipu/tokens`. `legal-page.module.css` and the Sonner host stop reading
   shadcn variables (`--border`, `--muted`, `--muted-foreground`,
   `--foreground`, `--popover`, `--popover-foreground`, `--radius`). No alias
   layer keeps the shadcn names alive: a second palette spreading through the
   app is the problem this removes.
2. **`<html class="dark">` goes** once a selector search confirms Tailwind's
   `dark:` was its only reader. The requirement is that light and dark keep
   working from the theme cookie, with no flash and no extra request.
3. The reset is ours: a small plain-CSS file, not a copy of Preflight.

No open questions remain.

### Out of scope

- The landing's CSS Modules (`components/home/*`, `features`, `legal-page`) and
  the `--kl-*` tokens: that is stage 3, a separate piece of work.
- Removing `@kaipu/web-ui` or Tailwind from the workspace. Only `web-hono` drops
  them; check other consumers before touching `packages/web-ui`.
- Changing Sonner's `theme="system"` behavior.

## Execution

Branch `refactor/web-drop-tailwind`, worktree `.claude/worktrees/web-drop-tailwind`,
from `origin/main` at `79a79a2b`. Every unit is a fresh subagent with a written
brief, run from that worktree. The main session (Opus) reviews each unit's diff
before the next one starts.

Checks referenced below, run from the repo root:

- **tests:** `bun run --filter web-hono test`
- **types:** `bun run --filter web-hono check-types`
- **build:** `bun run build --filter=web-hono`
- **css-check:** after build, each new StyleX class name in the touched files
  appears in the emitted `stylex-*.css`. A file missing from the PostCSS scanner
  compiles fine and ships classes with no rules.

### Unit 0 — Baseline captures · Haiku high

Before any code changes, on the untouched branch:

1. `bun run build --filter=web-hono`; record the emitted CSS files and sizes.
2. Start the web app and capture screenshots at 390px and 1280px wide, light and
   dark, of `/`, `/features`, `/roadmap`, one legal page, `/auth/login`, and the
   dashboard (signed in). Also capture a loading toast and the router's pending
   loader if reachable.
3. Record computed styles on a legal page for: `p` margin, `ul` padding, `img`
   display, `button` font, `h1` font-size and margin, `box-sizing` on a `div`.

Output: files under the session scratchpad and a short index of paths. These
are the "before" for unit 5. Proof: the index exists and every capture opens.

### Unit 1 — Root, loader, auth legal notice · Haiku high

Files (`apps/web-hono/src/`):

- `routes/__root.tsx:214` — `min-h-svh` → `minHeight: "100svh"`.
- `components/loader.tsx:5–6` — flex centering, `pt-8`, `animate-spin`.
- `components/legal/signup-legal-notice.tsx:24–29` — `text-xs leading-relaxed`
  (0.75rem / 1.625), muted color, underline offsets, `--kl-pink-tx` link with
  hover underline. Keep both `tone` branches and the rich translation links.

Also add these files' directories (or the files themselves) to `include` in
`apps/web-hono/postcss.config.cjs`.

Spin pattern to copy: `components/auth/google-button.tsx` (`stylex.keyframes`
rotating to 360deg, 1s linear infinite).

Proof: tests, types, build, css-check.

### Unit 2 — Legal public chrome · Haiku high (escalate to Sonnet medium)

Files: `components/landing/{public-shell,landing-nav,footer}.tsx`,
`components/legal/legal-links.tsx`, `components/theme-toggle.tsx`,
`components/locale-switcher.tsx`. Add their directories to the scanner.

Rules for the brief:

- Colors stay `var(--kaipu-…)` strings, not token imports (decision 3).
- One local `link` style and one local `cta` style in `landing-nav.tsx`, reused
  for the three links and two buttons. Anchors stay anchors.
- `transition` → `transitionProperty` plus longhands, `150ms`,
  `cubic-bezier(0.4, 0, 0.2, 1)` (the debt ledger explains why the shorthand
  string fails).
- Hover and `focus-visible` underline as conditional values on
  `textDecorationLine`; hover gated on `@media (hover: hover)`.
- `rounded-md` = `calc(0.625rem - 2px)`, `rounded-lg` = `0.625rem`; borders need
  explicit `borderStyle: "solid"` and width (Preflight no longer provides them
  after unit 5).
- Lucide icons: `size={16}` instead of `h-4 w-4`.

Proof: tests (including `landing-nav.test.tsx`), types, build, css-check, and a
legal page screenshot in both themes compared with unit 0.

### Unit 3 — Toaster icons · Haiku high

`components/app-toaster.tsx:24–40`: `size-4` → `size={16}`; `animate-spin` →
local keyframes; drop `className="toaster group"` and `cn-toast` (no selector
reads them once web-ui's stylesheet is gone; the research found none in the app).
Keep the host `style` custom properties; unit 5 repoints them at `--kaipu-*`.

Proof: tests, types, build, and one loading toast that resolves to success.

### Unit 4 — Delete the dead shell · Sonnet medium

Delete `components/{app-shell,header,user-menu,oauth-error-alert}.tsx`, their
tests, and `lib/utils.ts`. Before deleting, prove no caller with
`grep -rn` for each export (comments in `__root.tsx:212` and
`app-toaster.tsx:11` mention `AppShell`; rewrite those comments). Keep tests for
live auth and dashboard behavior, including the Google error mapping.

Proof: tests, types, build; `/auth/login?error=access_denied` and the profile
OAuth error still show their error.

### Unit 5 — Reset and dependency cutover · Sonnet high

1. Create `src/styles/base.css` in `@layer base`: the Preflight declarations the
   unit 0 computed styles show are in use (box-sizing, margin/padding reset,
   `border: 0 solid`, block media with `max-width: 100%`, form controls inherit
   font, heading/list normalization, inherited line height). Import it first in
   `src/index.css`; declare the layer order so StyleX and `kaipu-landing` win.
2. Point `legal-page.module.css` and `app-toaster.tsx` at `--kaipu-*` tokens
   (owner answer 1).
3. Remove `@import "@kaipu/web-ui/styles.css"` from `src/index.css`.
4. Remove `tailwindcss()` from `vite.config.ts`; remove `tailwindcss`,
   `@tailwindcss/vite`, `tailwind-merge`, `clsx`, `shadcn`, `tw-animate-css`
   and `@kaipu/web-ui` from `apps/web-hono/package.json`, plus `cva` and
   `next-themes` if a search shows no remaining import. Remove the web-ui inline
   pattern from `vitest.config.ts`. Update the comment in `postcss.config.cjs`.
   Run `bun install` to update the lockfile.
5. Remove `<html class="dark">` (owner answer 2); prove light and dark still
   come from the cookie on first paint.
6. Repo-wide in `apps/web-hono/src`: no `className` string left with a Tailwind
   utility (`grep -rnE 'className="[^"]*\b(flex|px-|py-|mt-|gap-|text-(xs|sm)|rounded|size-)'`
   returns nothing).

Proof: tests, types, build; the emitted CSS contains no `--tw-` and no
`@layer theme`; screenshots of every unit 0 page compared side by side, and the
unit 0 computed styles re-measured. Differences are listed, each either fixed
or accepted by the owner.

### Unit 6 — Docs · Haiku high

- `backlog/stylex-migration.md`: update the status banner and "Where it stands"
  table — web stage 4 done, landing modules (stage 3) still open.
- `backlog/technical-debt.md`: close entries this resolves; add any accepted
  visual differences from unit 5.
- Delete this plan in the shipping PR.

### Review

- After unit 5: an independent reviewer, **Sonnet high**, gets the branch diff,
  this plan and the unit 0/5 captures, and checks for Tailwind left behind,
  classes with no emitted rule, theme switching on legal pages, and reset
  regressions.
- Final branch review by the main session (Opus) before the PR leaves draft.

## Research behind this plan

Inventory and the StyleX 0.19.1 API check came from a read-only audit on
2026-12-02 (14 files with utilities on `main` at `50214f0d`; dead-code claims
re-verified by grep in the main session). Key findings:

- `@kaipu/web-ui/styles.css` is Tailwind source (`@import "tailwindcss"`,
  `tw-animate-css`, `@theme inline`), exported from `src/`, compiled by the
  app's plugin. Removing the plugin without removing that import breaks the build.
- The StyleX PostCSS scanner only includes `dashboard`, `account`, `roadmap`,
  `auth`, `desktop-auth`, `routes/dev`, `packages/ui` and the tokens.
- No `group-hover`, responsive, `space-*` or `divide-*` utility is left in live
  code; `kl-sr-only` is plain landing CSS and stays.
