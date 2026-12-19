# 05 — Harden and enable `image-text` on macOS

Priority `P0` · Depends on `04` (`feat/enable-image-inspect-macos`) · Branch `feat/enable-image-text-macos`

## Problem

`image-text` (`NIW2-705`, ADR 0055) enables local OCR on macOS via the bundled universal (`arm64` +
`x86_64`) Swift Vision helper, background warm-up, text selection/copy, and one-click text hide in
Redact (`blur`) mode. Six confirmed logical bugs remain before enabling it by default on macOS:

- **T1 (Privacy / data integrity):** `redactionRectsInPixels` projects _every_ `blur` — including
  `a.locked === true` — against current `basePlacement`. Skipping `a.locked` is required so
  already-baked blurs never strip innocent words from `visibleWords` or `.kaipu/<id>.text.json`.
- **T2 (Privacy / UX):** `visibleWords` filters by `scene.baseCrop` only, ignoring classic
  `scene.crop` and canvas `scene.exportFrame`, so `"N words found"` counts cropped-out words and
  `Cmd+A` copies cropped-out sensitive text.
- **T3 (Whole-image OCR failure on long tokens):** `packages/domain/src/schemas/text-recognition.ts:12`
  caps `word.text` at 512 chars and `words` at 20 000, while `main.swift:57-63` splits strictly on
  whitespace without capping length and `macos-vision.ts:52-53` parses all words in one `safeParse`.
  A single >512-char URL/JWT/base64 string or CJK line degrades the entire screenshot to
  `"unavailable"`.
- **T4 (Child process leak & unbounded concurrency):** No concurrency cap and no `before-quit`
  cleanup for `kaipu-text-recognition` / `powershell.exe` child processes or the 8 s warm-up timer;
  `helper-process.ts:88-91` drops `signal` in `close` logs (hiding AMFI `SIGKILL`).
- **T5 (Unavailable retry loop on Redact):** Clicking Redact (`blur`) increments `textPicks` via
  `hideActive`, retrying OCR when `status === "unavailable"` and re-flashing the 6 s banner on every
  click (while `Select text` / `textActive` must keep retrying per `screenshot-editor-page.text.test.tsx:246-265`).
- **T6 (`TextShimmer` misalignment):** `TextShimmer` (`text-notice.tsx:106-118`,
  `text-notice.module.css:62-68`) uses fixed `position: absolute; inset: 0` instead of aligning to
  the placed/cropped base image box.

Verified on `a67ac9fd9`:

- `apps/kaipu-record/src/renderer/src/features/screenshots/text-selection/geometry.ts:96-129` (`redactionRectsInPixels` at `:116` checks `if (a.kind !== "blur") continue;`); existing test `geometry.test.ts:89-91` (`"counts a locked redaction too"`) asserts the old behavior.
- `apps/kaipu-record/src/renderer/src/pages/screenshot-editor/screenshot-editor-page.tsx:598-625` (`visibleWords`, `hideActive`), `:1014` (`frameHidden`), `:2303-2307` (`<TextShimmer>`).
- `apps/kaipu-record/src/renderer/src/features/screenshots/text-selection/text-notice.tsx:106-118` and `text-notice.module.css:62-68`.
- `packages/domain/src/schemas/text-recognition.ts:12`, `apps/kaipu-record/native/text-recognition/main.swift:52-75`, `apps/kaipu-record/src/main/screenshots/text-recognition/macos-vision.ts:52-54` (`recognize()` returns string `"unavailable"`), `windows-ocr.ts:225-227`, `macos-vision.test.ts:54-59`, `windows-ocr.test.ts:72,78`.
- `apps/kaipu-record/src/main/screenshots/text-recognition/helper-process.ts:30-97` (`withStderr` at `:90`), `text-recognition-service.ts:39-41`, `apps/kaipu-record/src/main/index.ts:1515`, `apps/kaipu-record/scripts/build-mac-local.sh:41-44`.

## Scope

In scope:

- Fixing T1–T6 and adding `test -x resources/native/kaipu-text-recognition` to `scripts/build-mac-local.sh`
  (right after `npm run build` and before `npx electron-builder`).
- Setting `"image-text": { default: false, darwin: true }` in `src/shared/analytics.ts`.
- Updating `analytics-and-flags.mdx`, ADR `0055`, and unit tests.

Out of scope:

- Enabling `image-text` on Windows or Linux (`default: false`).
- Running OCR on added/pasted secondary `ImageAnnotation`s (base image only).

## Design

Files to touch:

| Action | Path                                                                                                                                                                                                                                                                                                                                | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `apps/kaipu-record/src/shared/analytics.ts`                                                                                                                                                                                                                                                                                         | Set `"image-text": { default: false, darwin: true }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Modify | `apps/kaipu-record/src/renderer/src/features/screenshots/text-selection/geometry.ts:96-129`                                                                                                                                                                                                                                         | Change line `116` to `if (a.kind !== "blur" \|\| a.locked) continue;` and update the `:97-98` JSDoc (T1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Modify | `apps/kaipu-record/src/renderer/src/pages/screenshot-editor/screenshot-editor-page.tsx:598-677,1014-1030,2303-2307`                                                                                                                                                                                                                 | (a) Move `visibleWords`, `marginWords`, `textSelection`, `clearTextSelection` effect, `copyText`, `useTextSelectionKeys`, `textLayer`, and `textTool` (`:598-677`) below `inspectCrop` (computed via `computeInspectCrop` from Issue `04` after `frameHidden`): if `inspectCrop && (inspectCrop.w <= 0 \|\| inspectCrop.h <= 0)` return `[]`, else pass `inspectCrop` to `selectableWords(...)` (T2); (b) in the `textActive \|\| hideActive` effect (`:615-620`), keep `textActive` retrying on `"unavailable"` (`text.test.tsx:246-265`), and skip `setTextPicks` when `!textActive && hideActive && recognizedRef.current.status === "unavailable"` (read via ref, not in effect deps) (T5); (c) when `scene.basePlacement` or `scene.baseCrop` is set, compute `{ x, y, w, h } = baseVisibleRect(geomBase)` and pass `style={{ inset: "auto", left: x*100%, top: y*100%, width: w*100%, height: h*100% }}` to `<TextShimmer>` (omitting `style` otherwise so `.shimmer`'s default `inset: 0` applies) (T6). |
| Modify | `apps/kaipu-record/src/renderer/src/features/screenshots/text-selection/text-notice.tsx:106-118`, `text-notice.module.css:62-68`                                                                                                                                                                                                    | Accept optional `style?: React.CSSProperties` on `TextShimmer` and apply `style={style}` on the shimmer `<div>` (keeping `.shimmer { position: absolute; inset: 0; }` as default) (T6).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Modify | `apps/kaipu-record/native/text-recognition/main.swift:52-75`                                                                                                                                                                                                                                                                        | Split any whitespace-delimited token with `utf16.count > 512` into `<= 512` UTF-16 chunks aligned on valid `String.Index` (never splitting a surrogate pair), computing chunk bounds as `Double(Int((rect.x + rect.w * Double(start) / Double(len)).rounded()))`, `x1 = Double(Int((rect.x + rect.w * Double(end) / Double(len)).rounded()))`, `w = max(1.0, x1 - x0)` (matching `Rect`'s `Double` fields at `main.swift:17`), and break both loops once `words.count == 20_000` (T3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Modify | `apps/kaipu-record/src/main/screenshots/text-recognition/macos-vision.ts:52-54`, `windows-ocr.ts:225-227`                                                                                                                                                                                                                           | Before `safeParse`, after narrowing `raw` to an object with `Array.isArray(raw.words)`, **only** split entries where `typeof w?.text === "string" && w.text.length > 512 && w.rect && Number.isFinite(w.rect.x) && Number.isFinite(w.rect.y) && Number.isFinite(w.rect.w) && w.rect.w > 0 && Number.isFinite(w.rect.h) && w.rect.h > 0` using `x0 = Math.round(x + (w * start) / len)`, `x1 = Math.round(x + (w * end) / len)`, `cw = Math.max(1, x1 - x0)`, then `.slice(0, 20_000)` after splitting. Do **not** drop malformed entries (`macos-vision.test.ts:54-59` and `windows-ocr.test.ts:78` still fail `safeParse` and return `"unavailable"`) (T3).                                                                                                                                                                                                                                                                                                                                                    |
| Modify | `apps/kaipu-record/src/main/screenshots/text-recognition/helper-process.ts:30-97`                                                                                                                                                                                                                                                   | Track live `ChildProcess` handles in a module `Set<ChildProcess>` (delete on `"close"`/`"error"`), export `killAllTextRecognitionHelpers(): void` (SIGKILL all + clear set), and format `:88-91` close error keeping `withStderr(...)`: `withStderr(signal ? \`helper killed by signal ${signal}\` : \`exit code ${code}\`)`(preserving`windows-ocr.test.ts:72`) (T4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Modify | `apps/kaipu-record/src/main/screenshots/text-recognition-service.ts:1-69`, `apps/kaipu-record/src/main/index.ts:1515`                                                                                                                                                                                                               | (a) Wrap `withWarmUpGate(raw, warmUp)` in a max-concurrency-1 FIFO queue inside `getTextRecognitionService()` (swallowing rejections on the queue tail `tail = next.catch(() => {})` so one error never wedges later requests); (b) store `:39`'s `setTimeout` handle and export `shutdownTextRecognitionService()` (clears timer, calls `killAllTextRecognitionHelpers()`, resets `service = null`); (c) call `shutdownTextRecognitionService()` next to `transcription?.shutdown()` in `main/index.ts:1515` (T4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Modify | `apps/kaipu-record/scripts/build-mac-local.sh:41-44`                                                                                                                                                                                                                                                                                | After `npm run build` and before `npx electron-builder`, add `test -x resources/native/kaipu-text-recognition \|\| { echo "missing kaipu-text-recognition helper" >&2; exit 1; }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Modify | Tests: `geometry.test.ts:89-91`, `macos-vision.test.ts`, `windows-ocr.test.ts`, `text-recognition-service.test.ts` (from Issue `01`), `screenshot-editor-page.text.test.tsx`, `screenshot-editor-page.text-hide.test.tsx`, `screenshot-editor-page.test.tsx` (pin `"image-text": false` in classic assertions), `analytics.test.ts` | Replace `geometry.test.ts:89-91` (`"counts a locked redaction too"`) with `"skips locked blurs so moved base keeps innocent words"`; note `editorImage.saved` already pins `"image-text": false` via `"image-editor-classic"` from Issue `03`; add regression tests for T2–T6 and macOS default `true` / non-macOS `false`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Modify | `apps/documentation/src/content/docs/desktop/analytics-and-flags.mdx`, `apps/documentation/src/content/docs/architecture/decisions/0055-text-recognition-is-a-port-served-by-the-os-engine-on-each-platform.mdx`                                                                                                                    | Document `image-text` default-on on macOS (`macOS: on / Win & Linux: off`), off behind flag on Win/Linux.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Contract:

```ts
// helper-process.ts
export function killAllTextRecognitionHelpers(): void;
// close error keeps withStderr(...):
// withStderr(signal ? `helper killed by signal ${signal}` : `exit code ${code}`)

// text-recognition-service.ts
export function shutdownTextRecognitionService(): void;

// Token splitting invariant (T3):
// MAX_WORD_CHARS = 512 (UTF-16 code units), MAX_WORDS = 20_000.
// Split only valid string entries > 512 with finite rect, then slice to 20_000.
// Never drop malformed entries before safeParse.
```

Reuse:

- `apps/kaipu-record/src/renderer/src/features/screenshots/inspect/pixel-buffer.ts` (`computeInspectCrop`, added in Issue `04`) — identical crop intersection for `visibleWords` (T2).
- `packages/domain/src/schemas/text-recognition.ts` (`helperOutputSchema`) — unchanged schema limits.

| Edge case                                                             | Expected behavior                                                                                        |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Reopened redacted shot, base moved/resized                            | `redactionRectsInPixels` ignores `a.locked`; innocent visible words stay selectable and survive autosave |
| Disjoint `exportFrame` / `baseCrop` (`inspectCrop.w === 0`)           | `visibleWords` returns `[]` directly (never passes `undefined` to `selectableWords`)                     |
| Screenshot has a 1 200-char JWT in DevTools                           | Split into `512 + 512 + 176` chunks; screenshot resolves `"ready"`                                       |
| Helper outputs malformed `{ text: "", rect: {}, line: -1 }`           | NOT dropped; `safeParse` rejects and `recognize()` returns `"unavailable"` (existing tests pass)         |
| Helper killed by AMFI (`SIGKILL`)                                     | Logged with `withStderr("helper killed by signal SIGKILL")`; degrades to `"unavailable"`                 |
| Status is `"unavailable"`: user clicks Redact (`blur`) vs Select text | Redact does NOT retry/re-flash banner; explicit Select text still retries                                |
| `Cmd+Q` mid-OCR or before 8 s warm-up fires                           | `shutdownTextRecognitionService()` clears timer, kills live helpers, resets `service = null`             |

Decisions: settled — serialize OCR to max concurrency `1` on top of `withWarmUpGate(raw, warmUp)`
instead of adding per-request cancel IPC, and replace outdated `geometry.test.ts:89-91`
(`"counts a locked redaction too"`) directly.

## Acceptance criteria

- [ ] **AC1** (mechanical) `flagDefault("image-text", "darwin")` is `true`, and `false` on `"win32"` and `"linux"` — test `"image-text defaults true only on darwin"` in `apps/kaipu-record/src/shared/analytics.test.ts`.
- [ ] **AC2** (mechanical) `redactionRectsInPixels` skips `a.locked === true` blurs and `geometry.test.ts:89-91` is updated — test `"skips locked blurs so moved base keeps innocent words"` in `apps/kaipu-record/src/renderer/src/features/screenshots/text-selection/geometry.test.ts`.
- [ ] **AC3** (judgment) `visibleWords` excludes words outside `exportFrame` and classic `scene.crop` (returning `[]` on disjoint crops), and clicking Redact when `status === "unavailable"` does not retry OCR while `Select text` still retries — tests in `screenshot-editor-page.text.test.tsx` and `screenshot-editor-page.text-hide.test.tsx`.
- [ ] **AC4** (judgment) Valid tokens > 512 UTF-16 units are split proportionally and outputs > 20 000 words are capped in `main.swift`, `macos-vision.ts`, and `windows-ocr.ts` without dropping malformed entries — tests in `macos-vision.test.ts` and `windows-ocr.test.ts`.
- [ ] **AC5** (judgment) Concurrent `recognize()` calls serialize to concurrency `1` (tail errors swallowed), `shutdownTextRecognitionService()` clears the warm-up timer and kills live helpers, and `close` logs `signal` via `withStderr` — tests in `apps/kaipu-record/src/main/screenshots/text-recognition-service.test.ts`.
- [ ] **AC6** (judgment) `TextShimmer` aligns to the placed/cropped base box via `style`, `scripts/build-mac-local.sh` checks `resources/native/kaipu-text-recognition`, `analytics-and-flags.mdx` + ADR `0055` are updated, and `TURBO_DAEMON=false bun run verify:local` exits `0`.

## Verification

```sh
bun run --cwd apps/kaipu-record test -- \
  src/shared/analytics.test.ts \
  src/main/screenshots/text-recognition/ \
  src/main/screenshots/text-recognition-service.test.ts \
  src/renderer/src/features/screenshots/text-selection/ \
  src/renderer/src/pages/screenshot-editor/screenshot-editor-page.text.test.tsx \
  src/renderer/src/pages/screenshot-editor/screenshot-editor-page.text-hide.test.tsx \
  ui-catalog/coverage.test.ts
TURBO_DAEMON=false bun run verify:local
```

Before the fix, `geometry.test.ts` fails because `redactionRectsInPixels([blur({ locked: true })], NATURAL)` returns a non-empty array instead of `[]`, `macos-vision.test.ts` fails because a 600-char token causes `recognize()` to return `"unavailable"` instead of `{ status: "ready", ... }`, and `screenshot-editor-page.text.test.tsx` fails because `Cmd+A` selects words outside `exportFrame`; after the fix, every command exits `0`.

## Stop and escalate if

- On macOS (`scripts/build-text-recognition.sh`), `swiftc` fails to compile the UTF-16 chunking change in `main.swift` (on Linux `build-text-recognition.sh` exits `0` without compiling — macOS CI / Mac mini compiles the updated binary).
