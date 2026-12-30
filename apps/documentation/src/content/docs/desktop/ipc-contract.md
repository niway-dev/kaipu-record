---
title: IPC Contract
description: How renderer and main talk in kaipu-record — the preload bridge, the typed contract, the trust boundary, and the rules every channel follows.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/shared/types/ipc.ts
  - apps/kaipu-record/src/shared/types/electron-api.ts
  - apps/kaipu-record/src/preload/index.ts
  - apps/kaipu-record/src/shared/workspace-stamp-guard.ts
  - apps/kaipu-record/src/main/workspaces/gate.ts
  - apps/kaipu-record/src/shared/native-capture.ts
  - apps/kaipu-record/src/renderer/index.html
---

## What it does

Every window reaches the operating system, the disk and the account only through
`window.electronAPI`, which the preload script builds. Main does the work and pushes changes back to
the windows. The channel list and the API shape are TypeScript, not prose.

## How it works

1. A renderer calls `window.electronAPI.*`; the preload maps it to `ipcRenderer.invoke` (needs an
   answer) or `send` (hot path and fire-and-forget: recording writes, ticks, commands).
2. Main handlers are registered per subsystem
   ([main process](/desktop/main-process-architecture/)).
3. Channel names are in `IPC_CHANNELS` (`shared/types/ipc.ts`), the bridge's shape in
   `KaipuElectronAPI` (`shared/types/electron-api.ts`). Read those for the list, payloads and results.
4. Main-to-renderer subscriptions return an unsubscribe function.

### Trust boundary

Renderer windows keep context isolation on and run with `sandbox: false`, under a CSP that allows
only own scripts, plus WASM and `blob:` workers for the [software AAC encoder](/desktop/recording-pipeline/#why-mediabunny-and-not-ffmpeg). The bridge is the intended surface. Preload also exposes the Electron toolkit's
`window.electron`, a generic IPC object that no renderer code uses. Only some handlers check the
sender, so validate arguments in every handler.

## Contracts

- **Item-scoped calls carry the window's workspace stamp** (`scopedInvoke`). The preload refuses them
  with `STALE_WORKSPACE` during a switch and discards stale answers; main's `WorkspaceGate` rejects an
  old stamp.
- **Vault calls are admitted, never queued:** during "Check and fix files" they reject with the
  maintenance marker ([Library Vault](/desktop/library-vault#check-and-fix-files)). Scan, fix and
  cancel answer with a status.
- **Recoverable failures are marked,** not matched by prose: item not found, ambiguous identity,
  unreadable record, maintenance.
- **A rename resolves by `assetId`,** answers the new id, and `kept-old-name` is a success with a
  reason.
- **A writer session belongs to the page that created it.** If the page reloads or dies, main ends it:
  a recording's partial file is kept for recovery, an export's is deleted.
- **A capture is written to the vault before anything else.** It answers with the new item, not its
  bytes; the PNG goes to a renderer with the capture only when that write failed.
- **The overlay's answer decides the capture mode,** and a window pick is accepted only against
  main's own window list and geometry. The first valid answer wins.
- **Three channels are raw strings** (`recording:get-screen-sources`, `capture-panel:resize`,
  `capture-panel:open-main`) and native capture has its own map (`shared/native-capture.ts`).

## Decisions

- **The types are the contract and this page lists no channels:** hand-kept tables drifted from the
  code. _Rejected:_ channel tables in the docs. _Reopen when:_ a consumer that cannot read the
  TypeScript needs the contract.
- **The bridge exposes only methods with a live main handler:** a typed method without a handler
  compiles and fails at run time. _Rejected:_ declaring the API ahead of main. _Reopen when:_
  registration is generated from the type, so the gap cannot exist.
- **The preload stamps item calls, not the pages:** a switch mid-call would otherwise act on the wrong
  library. _Rejected:_ main using whatever workspace is active when the call lands. _Reopen when:_ a
  switch reloads every window.
- **Pixels stay in main:** after a capture the renderer gets the new item's identity and reads it from
  the vault. _Rejected:_ returning the PNG with every capture. _Reopen when:_ a surface needs pixels
  before the file exists.

## Gotchas

- **`src/shared` takes no value import from a workspace package:** the preload bundles it and cannot
  load their TypeScript, so `window.electronAPI` is undefined and the app is black with green checks.
- **Do not use `window.electron`:** it bypasses the typed bridge and the workspace stamp.
- **A raw-string channel renamed on one side fails only at run time.**
- **Adding a method needs four edits:** the channel, the API type, the preload and the main handler;
  an item call also goes through `scopedInvoke` and the scoped handler wrapper.
