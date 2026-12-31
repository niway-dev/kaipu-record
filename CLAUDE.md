# Development Rules

## Brand Identity

Before changing Kaipu's name, story, logo, mascot, onboarding, or marketing copy, read
`apps/documentation/src/content/docs/marketing/brand-identity.md` — the canonical
brand decision. Other documents link to it; they do not redefine the origin.
The execution sequence lives in
`apps/documentation/src/content/docs/plans/2026-09-27-brand-and-website-rollout.md`.

## Development Workflow: MVP First, Then Refactor

When building new features, follow a two-phase approach:

### Phase 1: MVP (Speed)

Build the feature the simplest way possible. All logic can live inline in the frontend and backend:

- Add routes with inline business logic directly in `apps/server-hono/src/modules/`
- Add serverFn with inline logic in `apps/web-hono/src/server-functions/`
- Use `@kaipu/infra-db` repositories directly from route handlers
- Focus on making it work end-to-end (UI -> API -> DB)
- No need for use cases, domain interfaces, or mappers at this stage

### Phase 2: Refactor to Architecture Standards

Once the feature works, refactor to follow the layer architecture:

1. **Domain** (`packages/domain/`) -- Extract interfaces, schemas, types, constants
2. **Application** (`packages/application/`) -- Extract use cases that depend only on domain interfaces
3. **Infrastructure** (`packages/infra-db/`, `packages/infra-auth/`) -- Repository implementations, mappers
4. **Consumers** (`apps/*`) -- Thin handlers that wire application use cases with infra implementations

The dependency rule is strict: domain <- application <- infra, and only apps wire them together.

### When to Refactor

- When a second consumer needs the same logic (e.g., both web serverFn and API route)
- When business logic exceeds ~15 lines in a route handler
- When the feature is stable and tested

## Documentation

All design, planning, and feature documentation lives in the **docs site** at
`apps/documentation/` (Astro Starlight, `src/content/docs/`). That site is the single
source of truth for docs — not scattered `docs/` folders or app-local notes.

Rules:

- **Every new feature gets a doc** under `apps/documentation/src/content/docs/`:
  - `backlog/` — proposed or in-flight work, and shipped-but-unvalidated features.
    Start it with a status banner. The work queue is the issue tracker (Linear); there is no
    hand-kept backlog index.
  - `specs/` and `plans/` — design specs and implementation plans (including those the
    superpowers brainstorming / writing-plans skills produce). **Do not leave them in
    `docs/superpowers/` — migrate them here** (add Starlight frontmatter `title` +
    `description`, keep the body). They are ephemeral: the PR that ships the feature moves the
    surviving decisions into the feature doc and deletes them.
  - `features/<slug>.md` — the living doc of a feature, created or updated by the PR that
    ships it. Subsystem docs live the same way in `desktop/`, `deployment/` and `testing/`.
- **Living feature docs** (read the owning one before changing its code; the
  `cs-document-feature` skill defines the format and `.github/wachiman.md` is what PR review
  checks):
  - one flat file per feature, at most 120 lines, no code dumps, no history or status tables;
  - frontmatter `title`, `description`, `lastVerified` (`YYYY-MM-DD`) and `paths:` (every
    entry exists in the checkout);
  - four headings in order: `## What it does`, `## How it works`, `## Decisions`,
    `## Gotchas`; `## Modes & flags` and `## Contracts` only when the feature has them;
  - it states what `main` does today.
- **Decisions** are bullets under `## Decisions` in the owning doc (choice, why, rejected
  alternative, reopen signal), edited in place; git holds the history. A decision that spans
  three or more features goes under `## Invariants` in `architecture/index.mdx`. There are
  no numbered ADRs.
- **Status legend** (use in backlog docs):
  🔵 Proposed · 🟡 In progress · 🟢 Ready to validate (prod review pending) · ✅ Done.
  When a backlog feature ships, flip it to 🟢; after prod validation, mark it ✅.
- **Sidebar:** `apps/documentation/astro.config.mjs`. Every content folder autogenerates from
  its directory; creating the page is enough (Getting Started is the one fixed group). Order
  inside a group comes from `sidebar.order` in a page's frontmatter, never from a list. No hand-kept index anywhere: no rows to add to
  an index page, no changelog table, no ADR table, no sidebar list. Each PR that edits a
  shared list conflicts with every other branch in flight
  ([general-knowledge: adr-pattern, feature-docs-as-memory](https://github.com/csdev19/general-knowledge/blob/main/conventions/adr-pattern.md#no-hand-kept-index)).
- **Language:** doc bodies are English (repo content rule). Legacy Spanish docs are tech
  debt to translate; don't add new Spanish docs.

## Architecture

This project uses DDD + Hexagonal Architecture with layer-first package structure:

```
packages/domain/        Pure. Mobile-safe. Constants, schemas, types, interfaces.
packages/application/   Use cases. Server-only. Depends on domain interfaces.
packages/infra-db/      Infrastructure. Server-only. Drizzle repos, mappers, schemas.
packages/infra-auth/    Infrastructure. Server-only. Better Auth configuration.
```

Infrastructure packages use the `infra-*` naming convention to make architectural intent explicit.

## Client-Server Architecture (website + Kaipu Cloud)

`kaipu.app` is Kaipu Cloud's official address. The website (`apps/web-hono`, TanStack Start) serves
the marketing and legal pages and passes everything about an account to the Convex deployment
(`apps/cloud`), so a browser and the desktop app only ever see `kaipu.app` and its cookies are
first-party. Convex creates and validates every session. Production switches with the owner's
releases (cloud, then web, then desktop), not with a merge.

**How it works:**

- `/api/auth/*` and `/api/v1/*` pass with any method. `/auth`, `/videos`, `/account`, `/app-assets`
  and `/.well-known/kaipu.json` pass for GET and HEAD. `/ops/*` never passes
- The account pages are the SPA that the Convex deployment hosts (`apps/cloud/src`); the website has
  no sign-in, dashboard or account UI of its own, and old `/dashboard` links are redirected
- Plain `fetch()` to `KAIPU_API_URL`, the deployment's `*.convex.site` address: no Service Binding
- The proxy strips the caller's address headers, `Domain` from cookies and `set-auth-token` (the
  desktop reads the same signed token from `Set-Cookie`)
- With `WEB_PROXY_SECRET`, the visitor's address goes to Convex in its own header, so rate limits
  count each visitor and not the Worker
- Only the deployment's `SITE_URL` is a trusted web origin
- A self-hosted server is used at its own address and has none of this

**Key files:**

- `apps/web-hono/src/server.ts` — the Worker's entry: which paths pass, which old ones redirect
- `apps/web-hono/src/lib/cloud-proxy.ts` — the proxy, with the Worker's variables
- `packages/infra-cloudflare/src/proxy-handler.ts` — what it forwards and strips
- `packages/domain/src/constants/web-proxy.ts` — the names of the address and secret headers
- `apps/cloud/convex/lib/authRateLimit.ts` — when the deployment believes the forwarded address
- `apps/web-hono/wrangler.jsonc` — `KAIPU_API_URL` and the `kaipu.app` routes

**Important:**

- Local development needs `KAIPU_API_URL=http://127.0.0.1:3211` in `apps/web-hono/.env` (a local
  deployment, `bun run dev:cloud`). Without it the website talks to the **production** deployment
- `@kaipu/infra-auth` is NOT a dependency of the web app
- Details: `features/authentication-hardening` in the docs site. `apps/server-hono` is the old API,
  no longer behind the website
- After modifying a `wrangler.jsonc`, run `wrangler types` to regenerate `worker-configuration.d.ts`

## Package Import Rules

- `domain` never imports from `application` or `infra-*`
- `application` never imports from `infra-*` (uses domain interfaces)
- `infra-*` never imports from `application`
- `apps/kaipu-record/src/shared/**` never takes a **value** import from a workspace
  package — type-only imports are fine. That directory is reachable from the
  preload bundle, which externalizes workspace packages and then cannot load
  their TypeScript at runtime: the preload script fails, `window.electronAPI`
  comes back `undefined`, and the app opens to a black window with a green build,
  green types and a green test suite. Keep the value as a literal there (as
  `locale` and the shortcut accelerators do) and pin it with a test that imports
  the package — test files are not in that bundle.

## TypeScript: 7 checks, 5.9 builds

Every `check-types` script runs TypeScript 7 (the native compiler) through
`scripts/tsc7.ts`, which loads the root alias `typescript-7`. It needs about a third of the
CPU of 5.9 for the whole workspace. The catalog's `typescript` stays 5.9.3 because tsdown's
declaration builds and three desktop tests call the TypeScript JS API, which 7 does not ship.
Keep tsconfigs valid in both: no `baseUrl` (`paths` are relative to the tsconfig), and an
explicit `rootDir` when a project emits. Reopen when tsdown builds declarations with 7.

## Desktop UI map

A desktop UI PR adds its screens, areas and states to `apps/kaipu-record/src/shared/ui-map.ts`, spreads `uiArea("<AreaId>")` on each area's root, and adds a catalog state per area (`ui-catalog/catalog/`), per [UI state catalog](apps/documentation/src/content/docs/features/ui-state-catalog.md).

## Secrets: Infisical

For maintainers, all environment values come from Infisical: every `.env` is
**generated** and gitignored, never edited by hand. Contributors without Infisical
access copy the committed template where an app has one
(`cp apps/kaipu-record/.env.example apps/kaipu-record/.env`) and fill in their own
values where needed; `bun run verify` needs no `.env`.

First-time setup (once per machine):

```bash
bun run setup      # reports which global tools you are missing, and how to get them
infisical login
```

`scripts/setup-dev.sh` **checks, it never installs** — it reports what is missing
and the command to install it, so nothing lands on your machine that you did not
run yourself. See the
[tool-doctor pattern](https://github.com/csdev19/general-knowledge/blob/main/conventions/tool-doctor-pattern.md).

If Homebrew refuses with "Xcode is too outdated", this points it at the Command
Line Tools and fixes it for every formula:

```bash
sudo xcode-select --switch /Library/Developer/CommandLineTools
```

Do not install the CLI with `bun add` — bun blocks the `preinstall` that
extracts the binary, so you get the package without a working command.

Then generate the local files, from the repo root:

```bash
bun env:pull       # scripts/env-pull.sh: the .env of apps/web-hono and apps/kaipu-record
```

`bun env:push dev|prod` goes the other way, for the Convex server: Infisical → Convex dev, or
Infisical → GitHub `production`, from where the `cloud-v*` release sets them on Convex. Never set a
Kaipu Cloud variable on Convex or GitHub by hand
([secrets layout](apps/documentation/src/content/docs/deployment/secrets-layout.md)).

`env:pull` is the only command local development needs from Infisical:

- `bun run dev` reads each app's `.env` and never calls Infisical, so an
  Infisical outage cannot block it.
- `bun run db:*`, `plan` and `test:integration` load `packages/infra-db/.env`
  with `bun --env-file`. That file and `apps/server-hono/.env` belong to the old
  API and are filled in by hand. A variable set inline in the shell wins over the file.
- A missing file fails fast through `scripts/require-env.sh`, and the Zod
  schemas validate through `parseEnv` (`@kaipu/infra-env`); both point to
  `bun env:pull`.
- The pull is all or nothing: a failed fetch leaves every existing `.env` as it
  was.

Changing a value means changing it in Infisical, then `bun env:pull` and a
restart. Never hand-edit a generated `.env`.

Layout: environment slug `dev` (the UI shows it as "Development"). Secrets live
in four folders, by what a leak allows — `/public`, `/auth`, `/deploy`,
`/signing` — and tags name the consumer. `infisical export` has no
`--recursive`, so `env-pull.sh` and `scripts/server/lib/infisical.ts` list the
folders explicitly; a new folder must be added to both.

`scripts/with-env.sh` (live `infisical run`) remains only for the signed
production build in `apps/kaipu-record/scripts/build-mac-local.sh`. CI never
needs a secrets CLI: workflows inject their own values, and `require-env.sh`
passes straight through when `CI` is set.

## Native dependencies: no install scripts

There is **no `postinstall`** in this repo, and none should be added. `bun install`
is not allowed to compile code, download binaries, or run anything you have not
read — the same rule as `scripts/setup-dev.sh`, which checks and never installs.
The reusable form of this, including why it breaks unrelated CI jobs, is the
[native dependencies pattern](https://github.com/csdev19/general-knowledge/blob/main/desktop/native-dependencies.md).

The desktop app has one native dependency, `uiohook-napi` (the global mouse hook
behind auto-zoom on clicks). It is **patched**: `patches/uiohook-napi@<version>.patch`
(declared in the root `package.json` under `patchedDependencies`) carries the
upstream fix for a startup deadlock in `uIOhook.start()` that froze the whole app
at "start recording" ([SnosMe/uiohook-napi#66](https://github.com/SnosMe/uiohook-napi/pull/66),
unmerged as of 2026-10-28). `bun install` applies the patch to the C **sources**
only; the shipped prebuilt binary stays unpatched, and `electron-builder.yml` sets
`npmRebuild: false`, so the fix exists at runtime only after an explicit rebuild:

```bash
bun run rebuild:native   # compiles the patched sources against the installed Electron
```

`bun run setup` reports when that rebuild is pending and prints this command —
it compares a stamp in `node_modules` against the installed Electron version plus
a hash of `patches/*.patch` (`scripts/native-deps-stamp.sh`), so a fresh install,
an Electron bump or a changed patch all show up. Every packaging path
(`build:mac`, `build:unpack`, `build:win`, `build:linux`, `release-desktop.yml`)
calls it explicitly, because a release must not depend on someone remembering.

If you skip it the app still runs, and that is the trap: the Node prebuild is a
N-API module, so Electron loads it without complaint — you get the **unpatched**
hook with the deadlock, and nothing in the UI tells you. (The earlier belief that
a skipped rebuild degrades to "no clicks" was wrong; a hung main process on
2026-10-28 was running the prebuild.) `click-hook.ts` still degrades to "no clicks"
when the module is missing or fails to load. Bumping `uiohook-napi` means
re-checking whether the fix landed upstream and re-creating the patch
(`bun patch uiohook-napi`); `click-hook-native-patch.test.ts` fails until you do.

A unit test that builds the recording hub must mock `./click-hook`, as
`recording-hub.test.ts` does. Unmocked, a test that starts a cursor track starts
the real native tap; on the Linux CI runner (no display) libuiohook prints
`XOpenDisplay failure!` and kills the Vitest worker. Every test still passes, but
the run fails with `Worker exited unexpectedly`. Feature PRs skip the desktop
suite, so they never show it.

## Common Commands

- `bun run db:push` — Push Drizzle schema to DB (run from monorepo root, NOT from packages/infra-db/)
- `bun run db:studio` — Open Drizzle Studio to inspect DB
- `bun run rebuild:native` — Rebuild the desktop app's native deps for Electron (see above)

## Known Issues

- `@kaipu/web-ui` requires `dist/` to exist — the package exports point to built files (`./dist/index.d.ts`, `./dist/index.es.js`). If you get "Cannot find module" errors, run `bun run build` in `packages/web-ui/` to regenerate it. The `dist/` directory is committed to the repo and should be rebuilt after modifying web-ui components
