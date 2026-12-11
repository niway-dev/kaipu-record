# 01 — Per-OS feature flag defaults

Priority `P0` · Depends on `None` · Branch `feat/per-os-flag-defaults`

## Problem

`FLAG_DEFAULTS` and `RELEASE_FLAGS` are flat platform-agnostic constants, so enabling a feature on
macOS while keeping Windows and Linux behind the same flag currently hits four verified defects:

1. **PostHog `false`-override trap:** 5 of the 6 release flags remain enabled in PostHog for _"owner
   devices only"_. `posthog-js` returns `false` for non-matching users, overriding any `true`
   fallback. Any future Windows/Linux rollout on the same flag key would also return `false` on
   macOS.
2. **Static `RELEASE_FLAGS`:** Admin mode elevates every entry in `RELEASE_FLAGS` regardless of OS,
   which would mislabel macOS-graduated features as `source: "admin"`.
3. **Main-process startup race & override-clear gap:** `capture-while-recording.ts` starts with
   `reported = false`, and `text-recognition-service.ts` starts with `warmUp.enabled = false` and
   does not restore the effective value when a Developer-page override is cleared (`undefined`).
4. **Platform-blind readers:** `use-flag.ts`, `use-flag-states.ts`, and `recorder-engine.ts` index
   `FLAG_DEFAULTS[name]` directly without passing `window.electronAPI?.platform`.

Verified on `a67ac9fd9`:

- `apps/kaipu-record/src/shared/analytics.ts:29-61` (`FLAG_DEFAULTS`, `RELEASE_FLAGS`): flat `Record<FlagName, boolean>` and static filter.
- `apps/kaipu-record/src/renderer/src/features/analytics/analytics-client.ts:221-243` (`flagState`, `isFlagEnabled`): checks `override` → `adminModeAtLaunch() && RELEASE_FLAGS.includes(name)` → `posthog.isFeatureEnabled(name)` → `fallback`.
- `apps/kaipu-record/src/renderer/src/features/analytics/analytics-client-admin-mode.test.ts:66-77`: asserts pre-Option-A behavior where PostHog `false` overrides `fallback: true` on `native-cursor-capture`.
- `apps/kaipu-record/src/renderer/src/features/analytics/use-flag.ts:1-16`, `use-flag-states.ts:1-20`, `src/renderer/src/features/recording/recorder-engine.ts:4,442`: all read `FLAG_DEFAULTS[...]`.
- `apps/kaipu-record/src/preload/index.ts:140`: exposes `platform: process.platform` synchronously on `window.electronAPI`.
- `apps/kaipu-record/src/main/screenshots/capture-while-recording.ts:11-33`: `let reported = false`.
- `apps/kaipu-record/src/main/screenshots/text-recognition-service.ts:49-69`: `applyImageTextOverride(undefined)` is a no-op.

## Scope

In scope:

- Replacing flat `FLAG_DEFAULTS`/`RELEASE_FLAGS` with `FLAG_PLATFORM_DEFAULTS`, `flagDefault()`,
  `releaseFlagsFor()`, and `isReleaseFlag()` (all 6 release flags stay `{ default: false }` here —
  zero user-visible behavior change in this PR).
- Implementing Option A in `flagState()` (`fallback === true` returns `{ value: true, source: "default" }`
  without consulting PostHog; dev overrides still win), updating `analytics-client-admin-mode.test.ts:66-77`
  to match Option A, and gating Admin mode on `isReleaseFlag(name, platform)`.
- Fixing main-process startup defaults and `applyImageTextOverride(undefined)` restoration in
  `capture-while-recording.ts` and `text-recognition-service.ts`.
- Updating all renderer callers (`use-flag.ts`, `use-flag-states.ts`, `recorder-engine.ts`) and
  analytics unit tests, plus documenting per-OS defaults in `analytics-and-flags.mdx`.

Out of scope:

- Setting `darwin: true` on any of the 6 release flags (done one per PR in issues `02`–`07`).
- Changing `native-cursor-capture` default (stays `true` on all platforms).
- Deleting PostHog flags (manual owner step in `00-overview.md`).

## Design

Files to touch:

| Action | Path                                                                                                                       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Modify | `apps/kaipu-record/src/shared/analytics.ts:24-65`                                                                          | Replace `FLAG_DEFAULTS`, `RELEASE_FLAGS`, and their comments with `FlagPlatformDefault`, `FLAG_PLATFORM_DEFAULTS`, `flagDefault(name, platform?)`, `isReleaseFlag(name, platform?)`, and `releaseFlagsFor(platform?)`.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Modify | `apps/kaipu-record/src/renderer/src/features/analytics/analytics-client.ts:1-15,215-245`                                   | Import `isReleaseFlag` instead of `RELEASE_FLAGS`. Add `currentPlatform = () => window.electronAPI?.platform`. Update `flagState(name, fallback, platform = currentPlatform())` to return `{ value: true, source: "default" }` when `fallback === true` (after `override` check), and gate Admin mode on `isReleaseFlag(name, platform)`. Keep `isFlagEnabled(name, fallback)` delegating to `flagState(name, fallback).value`.                                                                                                                                                                                                                              |
| Modify | `apps/kaipu-record/src/renderer/src/features/analytics/use-flag.ts:1-17`                                                   | Replace `FLAG_DEFAULTS` import, JSDoc, and reads with `flagDefault(name, window.electronAPI?.platform)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Modify | `apps/kaipu-record/src/renderer/src/features/analytics/use-flag-states.ts:1-20`                                            | Replace `FLAG_DEFAULTS` import and read in `readRows()` with `flagDefault(name, window.electronAPI?.platform)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Modify | `apps/kaipu-record/src/renderer/src/features/recording/recorder-engine.ts:4,440-446`                                       | Replace `FLAG_DEFAULTS` import and `FLAG_DEFAULTS[flag]` with `flagDefault(flag, window.electronAPI?.platform)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Modify | `apps/kaipu-record/src/main/screenshots/capture-while-recording.ts:1-33`                                                   | Change `let reported: boolean \| null = null` and `setReportedCaptureWhileRecording(value: boolean \| null)`. Extend `resolveCaptureWhileRecording` input to `{ platform: NodeJS.Platform; override: boolean \| undefined; reported: boolean \| null; adminMode?: boolean }` preserving `input.platform === "darwin" && (...)` wrapper (Contract below). Pass `adminMode: launchAdminMode()` from `captureWhileRecordingEnabled`.                                                                                                                                                                                                                            |
| Modify | `apps/kaipu-record/src/main/screenshots/text-recognition-service.ts:45-69`                                                 | Add `let lastReported: boolean \| null = null` and exported pure `resolveImageTextEnabled(...)` (Contract below). In `reportImageTextFlag(enabled)`, set `lastReported = enabled` **before** checking overrides, then call `warmUp.setEnabled(resolveImageTextEnabled(...))`. In `applyImageTextOverride(override)`, pass the `override` argument directly (not `activeFlagOverrides()["image-text"]`) to `resolveImageTextEnabled({ platform: process.platform, override, reported: lastReported, adminMode: launchAdminMode() })` and pass the result to `warmUp.setEnabled(...)`. Call the same in `startTextRecognitionWarmUp()` after `warmUp.start()`. |
| Modify | `apps/kaipu-record/src/shared/analytics.test.ts:5-35,308-328`                                                              | Replace `FLAG_DEFAULTS`/`RELEASE_FLAGS` tests with `FLAG_PLATFORM_DEFAULTS`, `flagDefault`, `isReleaseFlag`, and `releaseFlagsFor` across `"darwin"`, `"win32"`, `"linux"`, `"freebsd"`, and `undefined`.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Modify | `apps/kaipu-record/src/renderer/src/features/analytics/analytics-client-admin-mode.test.ts:2,18-35,54-101,110-132,174-200` | Add optional `platform?: string` (defaulting to `"darwin"`) to `Api` and `launch()`. Replace `FLAG_DEFAULTS`/`RELEASE_FLAGS` with `flagDefault`/`releaseFlagsFor(platform)`. Update lines `66-77` (the pre-Option-A test) to assert Option A: `flagState("native-cursor-capture", true)` stays `{ value: true, source: "default" }` even after `withPosthog(client, { "native-cursor-capture": false })`, while dev override `false` still returns `{ value: false, source: "override" }`.                                                                                                                                                                   |
| Modify | `apps/kaipu-record/src/renderer/src/features/analytics/use-flag.test.tsx:15-18`, `use-flag-states.test.tsx:3,22-33`        | Replace `FLAG_DEFAULTS` comments/imports with `flagDefault`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Modify | `apps/kaipu-record/src/main/screenshots/capture-while-recording.test.ts:1-50`                                              | Add `"uses platform default and admin mode before renderer reports"` testing pure `resolveCaptureWhileRecording` directly (`reported: null, adminMode: true` on `darwin` and `win32`); keep existing calls passing via optional `adminMode?: boolean`.                                                                                                                                                                                                                                                                                                                                                                                                       |
| Create | `apps/kaipu-record/src/main/screenshots/text-recognition-service.test.ts`                                                  | Use `vi.resetModules()` in `beforeEach` (since `service` and `lastReported` are module singletons); mock `electron` (`app: { isPackaged: false, getAppPath: () => "/tmp" }`), `./text-recognition`, and `./text-recognition/warm-up` (`TextRecognitionWarmUp` spy on `setEnabled`). Test pure `resolveImageTextEnabled` and `"restores reported or default state when override is cleared"`.                                                                                                                                                                                                                                                                 |
| Modify | `apps/documentation/src/content/docs/desktop/analytics-and-flags.mdx:52-107`                                               | In the English "Feature flags" section, qualify lines `64-66` (_"A PostHog value otherwise wins over the default"_) so it states PostHog wins only when the platform default is `false`, and add one paragraph documenting `FLAG_PLATFORM_DEFAULTS`, `flagDefault(name, platform)`, and Option A (a flag whose default is `true` on the running OS returns `default` without consulting PostHog; dev overrides still win).                                                                                                                                                                                                                                   |

Contract:

```ts
// apps/kaipu-record/src/shared/analytics.ts
export type FlagPlatformDefault =
  | boolean
  | {
      readonly default: boolean;
      readonly darwin?: boolean;
      readonly win32?: boolean;
      readonly linux?: boolean;
    };

export const FLAG_PLATFORM_DEFAULTS: Record<FlagName, FlagPlatformDefault> = {
  "native-cursor-capture": true,
  "capture-while-recording": { default: false },
  "image-canvas": { default: false },
  "image-inspect": { default: false },
  "image-text": { default: false },
  "timeline-levels": { default: false },
  "zoom-filmstrip": { default: false },
};

export function flagDefault(name: FlagName, platform?: string): boolean {
  const entry = FLAG_PLATFORM_DEFAULTS[name];
  if (typeof entry === "boolean") return entry;
  if (platform === "darwin" && entry.darwin !== undefined) return entry.darwin;
  if (platform === "win32" && entry.win32 !== undefined) return entry.win32;
  if (platform === "linux" && entry.linux !== undefined) return entry.linux;
  return entry.default;
}

export function isReleaseFlag(name: FlagName, platform?: string): boolean {
  return !flagDefault(name, platform);
}

export function releaseFlagsFor(platform?: string): readonly FlagName[] {
  return FLAG_NAMES.filter((name) => isReleaseFlag(name, platform));
}

// apps/kaipu-record/src/main/screenshots/capture-while-recording.ts
export function resolveCaptureWhileRecording(input: {
  platform: NodeJS.Platform;
  override: boolean | undefined;
  reported: boolean | null;
  adminMode?: boolean;
}): boolean {
  const fallback =
    input.adminMode && isReleaseFlag("capture-while-recording", input.platform)
      ? true
      : flagDefault("capture-while-recording", input.platform);
  return input.platform === "darwin" && (input.override ?? input.reported ?? fallback);
}

// apps/kaipu-record/src/main/screenshots/text-recognition-service.ts
export function resolveImageTextEnabled(input: {
  platform: NodeJS.Platform;
  override: boolean | undefined;
  reported: boolean | null;
  adminMode?: boolean;
}): boolean {
  const fallback =
    input.adminMode && isReleaseFlag("image-text", input.platform)
      ? true
      : flagDefault("image-text", input.platform);
  return input.override ?? input.reported ?? fallback;
}
```

Reuse:

- `apps/kaipu-record/src/preload/index.ts:140` (`window.electronAPI.platform`) — already synchronous.
- `apps/kaipu-record/src/main/admin-mode.ts` (`launchAdminMode`) — already used in `flag-overrides.ts:4`.

| Edge case                                                                                                    | Expected behavior                                                                          |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `platform` is `undefined` or `"freebsd"`                                                                     | `flagDefault` returns `entry.default`                                                      |
| `fallback === true` and PostHog returns `false`                                                              | `flagState` returns `{ value: true, source: "default" }` (Option A)                        |
| `fallback === true` and dev override is `false`                                                              | `flagState` returns `{ value: false, source: "override" }`                                 |
| `fallback === false` (`win32`/`linux`), Admin mode on, PostHog `false`                                       | `flagState` returns `{ value: true, source: "admin" }`                                     |
| `resolveCaptureWhileRecording` on `"win32"` with `override: true, reported: true`                            | Still returns `false` (`input.platform === "darwin"` guard preserved)                      |
| `reportImageTextFlag(true)` called while dev override `false` is active, then override cleared (`undefined`) | `lastReported` recorded `true`; `applyImageTextOverride(undefined)` re-evaluates to `true` |

Decisions: Option A is confirmed by the owner (`00-overview.md`), explicitly superseding the old
assertion in `analytics-client-admin-mode.test.ts:66-77` where PostHog overrode `true` defaults.

## Acceptance criteria

- [ ] **AC1** (mechanical) `rg "FLAG_DEFAULTS|RELEASE_FLAGS" apps/kaipu-record/src/` returns exit `1` (zero matches, comments included — all 9 matching files verified on `a67ac9fd9` are listed in Files to touch above).
- [ ] **AC2** (mechanical) `flagDefault`, `isReleaseFlag`, and `releaseFlagsFor` match the Contract across `"darwin"`, `"win32"`, `"linux"`, `"freebsd"`, and `undefined` — test `"flagDefault resolves per-platform overrides and falls back to default"` in `apps/kaipu-record/src/shared/analytics.test.ts`.
- [ ] **AC3** (judgment) `flagState` bypasses PostHog `false` when `fallback === true` (including updating `analytics-client-admin-mode.test.ts:66-77`), still honors dev override `false`, and restricts Admin mode to `isReleaseFlag(name, platform)` — test `"graduated platform default ignores PostHog false while dev override still wins"` in `apps/kaipu-record/src/renderer/src/features/analytics/analytics-client-admin-mode.test.ts`.
- [ ] **AC4** (judgment) `resolveCaptureWhileRecording` resolves `override → reported → admin/default` under `platform === "darwin"` when `reported` is `null` — test `"uses platform default and admin mode before renderer reports"` in `apps/kaipu-record/src/main/screenshots/capture-while-recording.test.ts`.
- [ ] **AC5** (judgment) `resolveImageTextEnabled` resolves startup default before renderer reports and `applyImageTextOverride(undefined)` restores `lastReported` — test `"restores reported or default state when override is cleared"` in `apps/kaipu-record/src/main/screenshots/text-recognition-service.test.ts`.
- [ ] **AC6** (judgment) `analytics-and-flags.mdx` qualifies lines `64-66` and documents `FLAG_PLATFORM_DEFAULTS` + Option A in the English Feature flags section, and `TURBO_DAEMON=false bun run verify:local` exits `0`.

## Verification

```sh
bun run --cwd apps/kaipu-record test -- \
  src/shared/analytics.test.ts \
  src/renderer/src/features/analytics/ \
  src/main/screenshots/capture-while-recording.test.ts \
  src/main/screenshots/text-recognition-service.test.ts \
  src/renderer/src/pages/settings/developer-flags-section.test.tsx
TURBO_DAEMON=false bun run verify:local
```

Before the fix, `analytics-client-admin-mode.test.ts`'s Option A test fails because `flagState("native-cursor-capture", true)` returns `{ value: false, source: "posthog" }` (`analytics-client.ts:229`), and `capture-while-recording.test.ts` fails because `reported` starts as `false` instead of `null`; after the fix, every command exits `0`.

## Stop and escalate if

- `rg "FLAG_DEFAULTS|RELEASE_FLAGS"` finds references outside `apps/kaipu-record/src/` (e.g., `packages/*` or `apps/web-hono`).
