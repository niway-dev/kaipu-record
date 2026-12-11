# Linux desktop release builds (AppImage, .deb, .rpm) and web downloads

- **Status:** proposed (2026-12-11). Tracker: [#787](https://github.com/niway-dev/kaipu-record/issues/787).
- **Kind & path:** Feature · Architectural (reopens ADR 0023 and ADR 0068 non-goals for Linux distribution).
- **Verifier pass:** Reviewed once by `claude-opus-5-5` (high effort); blockers B1–B3 and S1–S9 incorporated below.

## Summary (one minute)

Kaipu Record runs on Linux (ADR 0068), yet `release-desktop.yml` ships only macOS and Windows. Layer 1 adds `build-linux` (`ubuntu-22.04`) to package x64 `AppImage`, `.deb`, and `.rpm` with `latest-linux.yml`, skips quit-time root installs on `.deb`/`.rpm`, and publishes via `publish` to R2 and GitHub Releases. Layer 2 adds Linux downloads on `kaipu.app`, merged once R2 holds the first release.

```mermaid
flowchart LR
  V[verify<br/>ubuntu-latest] --> M[build-mac<br/>macos-latest]
  V --> W[build-win<br/>windows-latest]
  V --> L[build-linux<br/>ubuntu-22.04<br/>AppImage · deb · rpm]
  M --> P[publish<br/>tag-only]
  W --> P
  L --> P
  P --> R2[Cloudflare R2<br/>updates/ · download/latest/]
  P --> GH[GitHub Release<br/>draft]
  R2 --> WEB[kaipu.app<br/>Hero · Closing · Dashboard]
```

## What changes

| Thing                                        | Today                                                   | After                                                                            |
| -------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Linux packaging (`electron-builder.yml`)     | Boilerplate `AppImage`, `snap`, `deb`; `electronjs.org` | `AppImage`, `deb`, `rpm`; Niway metadata; `libXt`/`libXrandr` runtime deps       |
| Linux auto-update (`auto-updater.ts`)        | `autoInstallOnAppQuit = true` everywhere                | Disabled for `.deb`/`.rpm` so closing the window never prompts for root          |
| Release workflow (`release-desktop.yml`)     | `verify` → `build-mac` ∥ `build-win` → `publish`        | Adds `build-linux` (`ubuntu-22.04`), R2 feed/downloads, and `package-type` check |
| Workflow guard (`check-release-workflow.ts`) | Pins `build-mac` and `build-win`                        | Pins `build-linux` and native-rebuild + stamp steps on all `build-*` jobs        |
| Web OS detection (`desktop-os.ts`)           | Detects `mac`, `windows`, `other`                       | Detects x86_64 desktop `linux` (excludes Android, mobile, CrOS, arm64)           |
| Web download links & auth banner             | Mac and Windows links only                              | Adds Linux `AppImage`, `.deb`, `.rpm`, Ubuntu FUSE note, `"Linux"` auth banner   |
| ADR 0023 & ADR 0068                          | List Linux distribution as a non-goal                   | Status tables note Linux non-goal reopened; decisions live in `linux-desktop.md` |

## Decisions

| #   | Decision                                                                                                             | Why                                                                                                                                                                            | Reopen when                                                                     | Lands in                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | Ship x64 `AppImage` + `.deb` + `.rpm` from one Ubuntu job; drop `snap`                                               | Universal AppImage plus native Ubuntu/Fedora packages. Rejected: `snap` (sandbox breaks XWayland/portals/uiohook), AppImage-only (poorer desktop/`kaipu://` integration).      | Linux `arm64` demand or Flatpak store distribution is prioritized               | `apps/documentation/src/content/docs/backlog/linux-desktop.md` |
| 2   | Run `build-linux` on `ubuntu-22.04` (glibc 2.35)                                                                     | Conservative LTS baseline matching `uiohook-napi`'s `GLIBC_2.34` floor across Ubuntu, Debian, Fedora, Arch. Rejected: `ubuntu-latest` (unnecessary newer baseline).            | GitHub deprecates `ubuntu-22.04`                                                | `apps/documentation/src/content/docs/backlog/linux-desktop.md` |
| 3   | Set `linux.artifactName: ${name}-${version}-${arch}.${ext}`, `desktopName`, and explicit `deb`/`rpm` runtime deps    | Matches R2 prune glob `*-<v>-*`, registers `kaipu://`, and ships `libXt`/`libXrandr` needed by `uiohook-napi`. Rejected: default depends (silently break click hook).          | `electron-builder` adds `libXt`/`libXrandr` to defaults or drops `uiohook-napi` | `apps/documentation/src/content/docs/backlog/linux-desktop.md` |
| 4   | Upload all three formats + `latest-linux.yml` to R2 `updates/`; set `autoInstallOnAppQuit = false` for `.deb`/`.rpm` | `electron-builder` v26 indexes all three; disabling quit-install avoids unexpected root prompts on window close while keeping "Restart" updates. Rejected: quit-time `pkexec`. | Native APT/DNF repo replaces `electron-updater` for `.deb`/`.rpm`               | `apps/documentation/src/content/docs/backlog/linux-desktop.md` |
| 5   | Release strategy: Layer 1 `release: direct` (tag-gated); Layer 2 `release: direct`, **merge-gated** on R2 HTTP 200   | `release-web.yml` deploys on any `web-v*` tag, so merging Layer 2 early ships 404s. Rejected: single combined PR or deploy-only gate.                                          | Automated R2 asset check gates `release-web.yml`                                | `apps/documentation/src/content/docs/backlog/linux-desktop.md` |
| 6   | Keep macOS E2E as release gate; verify Linux via CI build, `workflow_dispatch` on `main`, and manual QA checklist    | Mirrors Windows (ADR 0023); avoids Wayland/portal CI complexity until user volume justifies it. Rejected: Linux E2E lane now.                                                  | Linux exceeds 20% of active installs or ships two Linux-only regressions        | `apps/documentation/src/content/docs/backlog/linux-desktop.md` |

## Layers

| #   | Goal                                                                                                                                                                                                                                                              | Criteria                     | Risk      | Depends on |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------- | ---------- |
| 1   | Configure Linux x64 packaging (`AppImage`, `.deb`, `.rpm` + runtime deps), disable quit-time root install for `.deb`/`.rpm`, add `build-linux` + R2/GH publishing, extend `check-release-workflow.ts`, and update `linux-desktop.md` + ADR 0023/0068 status notes | AC1, AC2, AC3, AC4, AC5, AC6 | 🟡 Medium | —          |
| 2   | Add Linux download URLs, analytics, x86_64 desktop OS detection, auth banner platform, and `GetStarted`/`Hero`/`Closing` UI (`en`/`es`); absorb decisions into `linux-desktop.md` and delete this spec (merge only after R2 returns 200)                          | AC7, AC8, AC9                | 🟢 Low    | 1          |

## Open questions

None blocking. Maintainer defaults to `Niway <contacto@niway.dev>` (`SECURITY.md:10`); veto before go if needed.

## Out of scope

- Linux `arm64`, Flatpak, Snap, PPA, COPR, AUR, and GPG signing.
- Linux Playwright E2E lane in CI.
- `sticky-cta.tsx`, `top-nav.tsx`, and a Linux roadmap column.
- AppImage `app.relaunch()` (`index.ts:1463`, pre-existing).

## Failures this must protect against

- **Unpatched `uiohook-napi` shipped in Linux installers:** `npmRebuild: false` skips native rebuilds during packaging. `build-linux` must run `scripts/rebuild-native.sh` and verify `scripts/native-deps-stamp.sh`, enforced by `check-release-workflow.ts`.
- **Missing X11 runtime libs breaking click hook on minimal distros:** `uiohook_napi.node` links `libXt.so.6` and `libXrandr.so.2`, omitted by `electron-builder` defaults. Declare them in `deb.depends` and `rpm.depends`.
- **Unexpected root password prompt on closing the app (`.deb`/`.rpm`):** Linux quits on last window close (`window-close-policy.ts:36`), and `DebUpdater`/`RpmUpdater` invoke `pkexec`/`sudo`. Keep `autoInstallOnAppQuit = false` when `resources/package-type` is `deb` or `rpm`.
- **Wrong `package-type` baked into the wrong artifact:** `FpmTarget` writes `package-type` into shared `linux-unpacked/resources`. Build `AppImage` first and assert in `build-linux` that `.deb` carries `deb`, `.rpm` carries `rpm`, and `.AppImage` has no `package-type`.
- **Half-written R2 release or unpruned old Linux updates:** `publish` must fail before touching R2 if any of the 4 Linux files is missing, and filenames must retain `-${arch}` after `${version}` so `*-${v}-*` prunes old updates while preserving `latest-linux.yml`.
- **Linux CI flake blocking macOS/Windows releases:** `build-linux` sits in `publish.needs`; a transient apt or tool download error blocks the tag until the failed job is re-run in Actions.
- **Arm64 Linux, Android, or ChromeOS offered an x86_64 `.AppImage`:** `detectDesktopOs` checks mobile/Android first, excludes `CrOS` and `aarch64`/`arm`, and guards touch tablets (`maxTouchPoints > 1`).
- **404 links on `kaipu.app` after an unrelated `web-v*` release:** Do not merge Layer 2 until `curl -fsI` returns HTTP 200 on all three `download/latest/kaipu-*` URLs.

## Acceptance criteria

- [ ] **AC1** `electron-builder.yml` sets Linux x64 `AppImage`, `deb`, `rpm` (no `snap`), `AudioVideo`, `${name}-${version}-${arch}.${ext}`, and `libXt`/`libXrandr` depends.
- [ ] **AC2** `apps/kaipu-record/package.json` sets `desktopName: "kaipu-record.desktop"`, OS-neutral description, and `build:linux` calling `bun run build`.
- [ ] **AC3** `auto-updater.ts` disables `autoInstallOnAppQuit` for `.deb`/`.rpm`, keeping `AppImage` quit-install and Restart updates, with unit tests.
- [ ] **AC4** `release-desktop.yml` adds `build-linux` (`ubuntu-22.04`): rebuilds `uiohook-napi`, checks stamp, packages all three + `latest-linux.yml`, verifies `package-type`.
- [ ] **AC5** `publish` needs `build-linux`, verifies all four files, publishes to R2 (`updates/`, `download/<v>/`, `download/latest/`) and GitHub Release, and prunes old versions.
- [ ] **AC6** `bun run check-workflows` passes with `build-linux` in `REQUIRED_NEEDS` and rebuild + stamp checks on every `build-*` job.
- [ ] **AC7** `downloadUrls` and `platformForUrl` expose and classify `linuxAppImage`, `linuxDeb`, and `linuxRpm` at `download/latest/kaipu-*`.
- [ ] **AC8** `detectDesktopOs` returns `"linux"` for x86_64 desktop Linux (excluding Android, mobile, `CrOS`, `aarch64`/`arm`, touch) and `useDesktopPlatform` returns `"Linux"`.
- [ ] **AC9** `GetStarted`, `Hero`, and `Closing` render Linux downloads (`AppImage`, `.deb`, `.rpm`) and Ubuntu FUSE note (`en`/`es`); tests and `verify:local` pass.

---

## Detailed design

### Codebase truth (verified at `origin/main` `72571cf6e`)

- **Desktop runtime:** Linux XWayland relaunch (including detached `.AppImage` respawn in `apps/kaipu-record/src/main/index.ts:229`), `xdg-desktop-portal` screenshots, and click capture (`uiohook-napi`) are implemented (PRs #729, #730; ADR 0068). Closing the last window quits on Linux (`apps/kaipu-record/src/main/window-close-policy.ts:36`).
- **Auto-updater (`electron-updater@6.8.9`):** `out/main.js:45` reads `path.join(process.resourcesPath, "package-type")`. Absence selects `AppImageUpdater`; `"deb"` selects `DebUpdater`; `"rpm"` selects `RpmUpdater`. `DebUpdater` and `RpmUpdater` run `dpkg -i` / `dnf install --nogpgcheck -y` via `gksudo`/`kdesudo`/`pkexec`/`beesu`/`sudo` (`LinuxUpdater.js:35`, `DebUpdater.js:27`). `apps/kaipu-record/src/main/updater/auto-updater.ts:95-96` currently sets both `autoDownload = true` and `autoInstallOnAppQuit = true` unconditionally.
- **Packaging (`electron-builder@26.16.1`, `app-builder-lib@26.16.1`):**
  - `getArtifactArchName(Arch.x64, ext)` returns `x86_64` for `AppImage` and `rpm`, and `amd64` for `deb`.
  - With `linux.artifactName: ${name}-${version}-${arch}.${ext}`, `electron-builder --linux --x64 --publish never` outputs:
    - `kaipu-record-${VERSION}-x86_64.AppImage` (blockmap embedded via `appendBlockmap()`, no separate `.blockmap` file)
    - `kaipu-record-${VERSION}-amd64.deb`
    - `kaipu-record-${VERSION}-x86_64.rpm`
    - `latest-linux.yml` (merges all three targets into `files:`)
  - `FpmTarget.js:140` writes `package-type` into the shared `linux-unpacked/resources` directory when building `deb` and `rpm`. Target list order (`[AppImage, deb, rpm]`) builds `AppImage` first (no `package-type`), then `deb` (`deb`), then `rpm` (`rpm`).
  - `FpmTarget.js:315-327` default `depends` omit `libXt` and `libXrandr`. `uiohook_napi.node` links `-lX11 -lXrandr -lXtst -lpthread -lXt` (`binding.gyp:44`), so `.deb` needs `libxt6` + `libxrandr2` and `.rpm` needs `libXt` + `libXrandr` added to the defaults.
  - `LinuxTargetHelper.js:228-255` warns on every Linux target when `desktopName` is missing in `package.json`. Setting `"desktopName": "kaipu-record.desktop"` resolves the warning and ensures `app.setAsDefaultProtocolClient` (`index.ts:302`) associates `kaipu://` with `kaipu-record.desktop`. Under XWayland (ADR 0068), verify `xprop WM_CLASS` during QA; if it reports `"Kaipu Record"`, set `linux.desktop.entry.StartupWMClass` accordingly.
- **Recorded decisions reopened:**
  - `apps/documentation/src/content/docs/architecture/decisions/0023-one-release-workflow-per-os-build-jobs-one-publisher.mdx` lists Linux under `## Non-goals`.
  - `apps/documentation/src/content/docs/architecture/decisions/0068-linux-runs-under-xwayland-and-captures-through-the-portal.mdx` lists `Publishing Linux builds or an update channel (ADR 0023)` under `## Non-goals`.
  - Per `cs-kitchen` (no new `docs/adr/` files) and repo history conventions, Layer 1 adds an `Amended by` note in the Status tables of ADR 0023 and ADR 0068 pointing to `backlog/linux-desktop.md` without erasing their historical body.

### Layer 1 — Linux packaging, auto-updater safety & CI release pipeline

#### Files touched

1. `apps/kaipu-record/electron-builder.yml`:
   - Under `linux:`: `executableName: kaipu-record`, `syncDesktopName: true`, `target: [AppImage, deb, rpm]`, `maintainer: Niway <contacto@niway.dev>` (from `SECURITY.md:10`), `vendor: Niway`, `category: AudioVideo`, `artifactName: ${name}-${version}-${arch}.${ext}`.
   - Under `deb:`: set `depends` to electron-builder defaults (`libgtk-3-0`, `libnotify4`, `libnss3`, `libxss1`, `libxtst6`, `xdg-utils`, `libatspi2.0-0`, `libuuid1`, `libsecret-1-0`) plus `libxt6` and `libxrandr2`.
   - Under `rpm:`: set `depends` to electron-builder defaults (`gtk3`, `libnotify`, `nss`, `libXScrnSaver`, `(libXtst or libXtst6)`, `xdg-utils`, `at-spi2-core`, `(libuuid or libuuid1)`) plus `libXt` and `libXrandr`.
   - Remove the standalone `appImage:` block (inherited from `linux.artifactName`).
2. `apps/kaipu-record/package.json`:
   - Add `"desktopName": "kaipu-record.desktop"`.
   - Change `"description"` to `"Kaipu Record — local-first screen + camera recorder."`.
   - Change `"build:linux"` to `"bash ../../scripts/rebuild-native.sh && bun run build && electron-builder --linux"`.
3. `apps/kaipu-record/src/main/updater/auto-updater.ts` (+ unit test):
   - Extract a small pure helper `shouldAutoInstallOnQuit(platform: NodeJS.Platform, packageType: string | null): boolean`: returns `false` when `platform === "linux"` and `packageType` is `"deb"` or `"rpm"`; returns `true` otherwise (including macOS, Windows, and Linux `AppImage` where `package-type` is absent).
   - Read `path.join(process.resourcesPath, "package-type")` safely (missing file → `null`) inside `initAutoUpdater()` to set `autoUpdater.autoInstallOnAppQuit`.
4. `.github/workflows/release-desktop.yml`:
   - Update header and `publish`/prune comments to include Linux (`build-linux`, `desktop-linux`, `latest-linux.yml`).
   - Add `build-linux` (`needs: verify`, `runs-on: ubuntu-22.04`, `timeout-minutes: 60`, `environment: production`):
     - Checkout, Setup Bun (`1.3.4`).
     - `sudo apt-get update && sudo apt-get install -y --no-install-recommends libx11-dev libxrandr-dev libxtst-dev libxt-dev rpm xz-utils libcrypt1 squashfs-tools`.
     - `bun install --frozen-lockfile`.
     - `bash scripts/rebuild-native.sh` + native-deps stamp check (`scripts/native-deps-stamp.sh`).
     - `bun run build` in `apps/kaipu-record` with the same `MAIN_VITE_*` and `VITE_POSTHOG_*` env guards as `build-mac` and `build-win`.
     - `bunx electron-builder --linux --x64 --publish never` in `apps/kaipu-record`.
     - Verify `package-type` isolation on the built artifacts:
       - `dpkg-deb --fsys-tarfile dist/kaipu-record-${VERSION}-amd64.deb | tar -xO './opt/Kaipu Record/resources/package-type'` equals `deb`.
       - `rpm2cpio dist/kaipu-record-${VERSION}-x86_64.rpm | cpio -i --to-stdout './opt/Kaipu Record/resources/package-type'` equals `rpm`.
       - `unsquashfs -o <offset> -l` or `--appimage-extract` confirms the `.AppImage` has **no** `resources/package-type` file.
     - Upload workflow artifact `desktop-linux` (`*.AppImage`, `*.deb`, `*.rpm`, `latest-linux.yml`, `if-no-files-found: error`, `retention-days: 3`).
   - Update `publish`:
     - `needs: [build-mac, build-win, build-linux]`, `timeout-minutes: 45`.
     - Download `desktop-linux` to `artifacts/linux`.
     - Add `need` guards for `kaipu-record-${VERSION}-x86_64.AppImage`, `kaipu-record-${VERSION}-amd64.deb`, `kaipu-record-${VERSION}-x86_64.rpm`, and `latest-linux.yml`.
     - Copy `*.AppImage`, `*.deb`, `*.rpm`, and `latest-linux.yml` to `s3://${R2_BUCKET}/updates/`.
     - Copy installers to `download/${VERSION}/` and `download/latest/` as `kaipu-x86_64.AppImage`, `kaipu-amd64.deb`, and `kaipu-x86_64.rpm`.
     - Add `artifacts/linux/*.AppImage`, `artifacts/linux/*.deb`, `artifacts/linux/*.rpm`, `artifacts/linux/latest-linux.yml` to `softprops/action-gh-release@v2`.
5. `scripts/check-release-workflow.ts`:
   - Update `REQUIRED_NEEDS = ["build-mac", "build-win", "build-linux"]` and header comment.
   - Add check asserting every `build-*` job runs `scripts/rebuild-native.sh` and `scripts/native-deps-stamp.sh`.
6. Docs updated in Layer 1:
   - `apps/documentation/src/content/docs/backlog/linux-desktop.md`: update the Auto-update row, `-x86_64` output filename, local Fedora `libxcrypt-compat` note, and recovery note for a failed `build-linux` job.
   - Add `Amended by` status note to ADR 0023 and ADR 0068 pointing to `backlog/linux-desktop.md`.

#### Layer 1 verification & pre-tag Linux QA checklist

- Automated: `bun run check-workflows`, unit tests for `auto-updater.ts`, `TURBO_DAEMON=false bun run verify:local`, local `electron-builder --linux AppImage --x64 --publish never` verifying `kaipu-record-<v>-x86_64.AppImage` and `latest-linux.yml` exist.
- CI dry-run: After Layer 1 merges to `main`, trigger `workflow_dispatch` on `Release Desktop` from `main` (required because the `production` environment only allows `main` and release tags; runs all three OS jobs without touching R2 or GitHub Releases) and download the `desktop-linux` artifact.
- Manual QA checklist on Ubuntu 22.04, Ubuntu 24.04, and Fedora (each applicable format):
  - [ ] Launches cleanly (AppImage FUSE2 / `libfuse2t64` on Ubuntu 24.04; `.deb` AppArmor profile on Ubuntu 24.04; `.rpm` on Fedora).
  - [ ] XWayland relaunch succeeds on Wayland sessions.
  - [ ] `xprop WM_CLASS` matches `.desktop` entry / dock icon groups properly (note if `StartupWMClass` override is needed).
  - [ ] `kaipu://` browser sign-in returns to the app (`.deb`/`.rpm`) and paste-code fallback works (AppImage).
  - [ ] Click hook (`uiohook-napi`) loads without missing `libXt`/`libXrandr` errors and records clicks.
  - [ ] Updating from N-1 → N: AppImage updates smoothly (note: unversioned `kaipu-x86_64.AppImage` updates in place; versioned GitHub Release copy renames on update); `.deb`/`.rpm` does **not** prompt for root on window close and updates when clicking "Restart".
  - [ ] Tray icon behavior verified on Fedora GNOME (noting AppIndicator extension dependency if absent).

### Layer 2 — Web downloads, OS detection, auth banner & doc absorption

#### Files touched

1. `apps/web-hono/src/lib/analytics.ts`:
   - Extend `DownloadPlatform` with `"linux-appimage" | "linux-deb" | "linux-rpm"`.
2. `apps/web-hono/src/lib/download.ts` + `download.test.ts`:
   - Add `linuxAppImage` (`kaipu-x86_64.AppImage`), `linuxDeb` (`kaipu-amd64.deb`), `linuxRpm` (`kaipu-x86_64.rpm`), mapped in `platformForUrl`.
3. `apps/web-hono/src/lib/desktop-os.ts` + `desktop-os.test.ts`:
   - Add `"linux"` to `DesktopOs`; after the mobile/Android check, match `userAgentData.platform === "linux"` or `/linux/i.test(ua)` only when `!/cros|aarch64|arm/i.test(ua)` and `(nav.maxTouchPoints ?? 0) <= 1`. Flip the existing Linux test in `desktop-os.test.ts:23` and add cases for `aarch64`, `CrOS`, Android, and touch devices.
4. `apps/web-hono/src/components/auth/use-desktop-platform.ts` (+ test):
   - Map `os === "linux"` to `"Linux"` so desktop sign-in banners identify Linux properly.
5. `apps/web-hono/src/components/dashboard/get-started.tsx` + `get-started.test.tsx`:
   - Add `os === "linux"` branch featuring `Download for Linux (AppImage)` (`Terminal` icon from `lucide-react`) with `.deb`, `.rpm`, Mac, and Windows in `others`. Add Linux links to `mac`, `windows`, and `other` branches.
6. `apps/web-hono/src/components/home/hero.tsx`:
   - Add desktop-only secondary `Linux (beta)` `DownloadLink` pointing to `downloadUrls.linuxAppImage`.
7. `apps/web-hono/src/components/home/closing.tsx` + `closing.module.css`:
   - Add `Linux (AppImage)` secondary button in `.buttons`.
   - Add `.linuxPackages` row below `.buttons` with `DownloadLink`s for `Ubuntu / Debian (.deb)` and `Fedora / RHEL (.rpm)`.
   - Add a concise Linux note alongside `downloadWindowsSmartScreen` covering `chmod +x`, `libfuse2t64` on Ubuntu 24.04, and preferring `.deb`/`.rpm` for automatic desktop/`kaipu://` integration.
8. `packages/i18n/messages/en.json` and `packages/i18n/messages/es.json`:
   - Add `landing` keys (`downloadLinuxBeta`, `downloadLinuxAppImage`, `downloadLinuxPackagesLabel`, `downloadLinuxDeb`, `downloadLinuxRpm`, `downloadLinuxNote`) and `dashboard` keys (`downloadLinux`, `downloadLinuxShort`, `downloadLinuxDeb`, `downloadLinuxRpm`); update `homeCtaFootnote` and `homeHeroFootnote` in both locales.
9. Documentation absorption (`cs-document-feature` Mode 1):
   - Absorb surviving decisions from this spec into `apps/documentation/src/content/docs/backlog/linux-desktop.md`.
   - Delete `docs/specs/2026-12-11-linux-desktop-release-design.md`.

#### Layer 2 verification & merge gate

- Automated: `bun --cwd packages/i18n test`, `bun --cwd apps/web-hono test`, `TURBO_DAEMON=false bun run verify:local`.
- **Merge gate (blocks merging Layer 2, not just deploying):** Before merging Layer 2 to `main`, verify all three R2 URLs exist from the first `desktop-v*` release with Layer 1:
  ```bash
  for f in kaipu-x86_64.AppImage kaipu-amd64.deb kaipu-x86_64.rpm; do
    curl -fsI "https://updates.kaipu.app/download/latest/${f}" >/dev/null
  done
  ```

### Sources & research

- **electron-builder & electron-updater internals:** Verified directly in `app-builder-lib@26.16.1` (`AppImageTarget.js`, `FpmTarget.js`, `LinuxTargetHelper.js`, `updateInfoBuilder.js`, `builder-util/out/arch.js`) and `electron-updater@6.8.9` (`main.js`, `LinuxUpdater.js`, `DebUpdater.js`), plus electron-builder docs (`https://www.electron.build/linux`).
- **AppImage portability & Ubuntu 24.04 runtime notes:** AppImage guidelines (`https://docs.appimage.org/introduction/concepts.html`); Ubuntu 24.04 requires `libfuse2t64` for FUSE2 AppImages and enforces AppArmor userns restrictions (`electron-builder` v26 bundles an AppArmor profile for `.deb`/`.rpm`, `FpmTarget.js:143-145`).
- **Repo references:** `SECURITY.md:10`, ADR 0023, ADR 0068, `apps/documentation/src/content/docs/specs/2026-10-15-windows-release-design.md`, and `apps/documentation/src/content/docs/backlog/linux-desktop.md`.
