- The desktop app's Electron boundary (`apps/kaipu-record`): the renderer reaches the main
  process only through the preload's `contextBridge` API. A change that widens it, or passes
  unchecked renderer input to the main process, is a security finding.
- `apps/kaipu-record/src/shared/**` never takes a value import from a workspace package, only
  type imports: that directory reaches the preload bundle, and a value import there opens the app
  to a black window with green builds and tests. A value import there is a correctness finding.
- Package import rules: `domain` never imports `application` or `infra-*`; `application` never
  imports `infra-*`; `infra-*` never imports `application`; `apps/mobile` imports only
  `@kaipu/domain`.
- The website passes auth, the API and the account pages to the Convex deployment (`apps/cloud`):
  it never runs Better Auth, has no sign-in or account UI and does not depend on `@kaipu/infra-auth`.
- No `postinstall` or other install scripts, and no hand-edited generated `.env` files (values
  come from Infisical).
- Documentation lives in `apps/documentation/src/content/docs/`, in English: a new feature gets a
  doc in `features/`, and its non-obvious choices are bullets in that doc's `## Decisions`, edited
  in place (git holds the history). There are no ADR files; do not flag a deleted ADR. A missing
  doc is a note.

Accepted decisions live in the `## Decisions` section of the owning doc under
`apps/documentation/src/content/docs/` (`features/`, `desktop/`, `testing/`, `deployment/`), not in
`docs/adr/`. A change that contradicts a `## Decisions` bullet without rewriting it is a "note"
with category `adr`.
