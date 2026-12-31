---
title: macOS build signing
description: How the desktop app is signed with Developer ID and notarized, locally and in the release workflow.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/electron-builder.yml
  - apps/kaipu-record/build/entitlements.mac.plist
  - apps/kaipu-record/build/entitlements.mac.inherit.plist
  - apps/kaipu-record/scripts/build-mac-local.sh
  - apps/kaipu-record/package.json
  - scripts/with-env.sh
  - scripts/rebuild-native.sh
  - .github/workflows/release-desktop.yml
---

## What it does

The macOS app ships outside the Mac App Store as a direct download, signed with a **Developer ID Application** certificate (team `K9TKC5GG76`) and notarized by Apple, so it opens without a Gatekeeper warning. Releases are built by GitHub Actions; a maintainer with the signing material can also build one locally.

## How it works

- **Release:** a `desktop-v*` tag runs `release-desktop.yml`: `verify`, then the macOS job rebuilds native deps, builds, runs the Playwright E2E, signs and notarizes arm64 and x64, and checks that the native helpers are signed with the hardened runtime. `publish` uploads the update feed and DMGs to R2 (`updates.kaipu.app`) and creates a draft prerelease on GitHub. See [Release pipeline](/deployment/release-pipeline/).
- **Local:** `bun run build:mac` in `apps/kaipu-record` runs `build-mac-local.sh`: rebuild native deps, fetch signing values through `scripts/with-env.sh --env prod`, `npm run build`, check the OCR helper exists, then `electron-builder --mac --publish never` for the host architecture. Output is in `apps/kaipu-record/dist/`.
- **Verify a local build:**
  - `codesign -dv --verbose=4 "<app>"` shows the identity and hardened runtime.
  - `spctl -a -vvv --type exec "<app>"` says `Notarized Developer ID`.
  - `xcrun stapler validate "<app>"` confirms the stapled ticket.

## Contracts

- `appId` is `com.niway.kaipu-record`; `productName` is `Kaipu Record`.
- `mac.hardenedRuntime: true` and `mac.notarize: true`. Notarization runs only when the `APPLE_API_*` variables are set; without them the build is signed only.
- Entitlements: the app has `allow-jit`, `device.audio-input` and `device.camera`; helpers inherit `allow-jit` and `inherit`.
- Signing values are `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` (Infisical `/signing`, see [secrets layout](/deployment/secrets-layout/)). None has a `VITE_` prefix, so none is inlined into the bundle.
- In CI they are secrets of the `production` Environment: `CSC_LINK` is the base64 `.p12`; `APPLE_API_KEY` is the `.p8` (base64 or PEM), written to a temp file.

## Decisions

- **Developer ID and direct download.** The signer reads as an individual's name because the Apple account is Individual, which is expected. _Rejected:_ an Apple Distribution / Mac App Store build. _Reopen when:_ the app is submitted to the Mac App Store.
- **Notarize with an App Store Connect API Team Key.** _Rejected:_ the `{teamId}` object form of `notarize`, which `electron-builder@26` rejects; the key already identifies the team. _Reopen when:_ the key type changes.
- **Local signing uses the `prod` environment, not a hand-kept file:** a signed artifact is a production artifact, and development endpoints must not be baked into it. _Rejected:_ a local `.env.signing`. _Reopen when:_ local signed builds are retired in favour of CI only.
- **Native deps are rebuilt explicitly** because `npmRebuild: false`. _Rejected:_ a `postinstall`. _Reopen when:_ the `uiohook-napi` patch lands upstream.

## Gotchas

- `build-mac-local.sh` asks Infisical for `--path /kaipu-record`, but the signing values are documented in `/signing` with a `kaipu-record` tag, including a `dev` copy. Not run here; if the values come back empty, export them yourself and run with `SKIP_INFISICAL=1`.
- The local script does not fetch `MAIN_VITE_SERVER_URL` / `MAIN_VITE_WEB_URL`. electron-vite reads them from `apps/kaipu-record/.env`, which `bun env:pull` fills with **development** values: set the production URLs inline when you build.
- `apps/kaipu-record/.env.signing.example` is still tracked but the script no longer reads `.env.signing`.
- `401 Unauthorized` while notarizing: a Team Key needs `APPLE_API_ISSUER`; an Individual Key must omit it.
- A notarized app that crashes on launch with a library-validation error: try the commented keys in `entitlements.mac.plist`, one at a time.
- Keep the `.p12` and `.p8` outside the repository, in a path without spaces (a space breaks the build).
- A CI `CSC_LINK` holds the file's base64, never a local path.
