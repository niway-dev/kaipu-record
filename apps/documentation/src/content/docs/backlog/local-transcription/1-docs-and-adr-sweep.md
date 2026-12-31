---
title: "Local transcription research 1: docs and ADR sweep"
description: "Written by Claude Haiku, sweeping the docs, ADRs, Linear and hub pages for prior local-transcription work."
sidebar:
  order: 1
---

> Evidence, kept verbatim (2026-11-15, design of [NIW2-818](https://linear.app/niway/issue/NIW2-818/local-transcription-with-parakeet-transcript-panel-and-subtitle-export)). The [spec](/specs/2026-11-15-local-transcription-design/) wins where they disagree.

## Brief

Read-only sweep. Do not edit, commit or create anything.

## Report

## ADR titles

When this sweep ran, the decision records lived in a folder of 49 ADRs (numbered 0001-0058, with gaps). The folder has since been migrated: each decision now sits in the `## Decisions` section of the doc that owns the topic, and the folder is gone. The topics the sweep listed, with where they live today:

- **CI, release and previews:** [PR checks](/deployment/pr-checks/) (local-first verification, release-candidate-only checks, the advisory Claude review), [Release pipeline](/deployment/release-pipeline/) (Draft to Ready readiness, one desktop release workflow with a build job per OS) and [CI/CD pipelines](/deployment/ci-cd-pipelines/) (no web previews).
- **Desktop E2E harness:** [Desktop E2E harness](/testing/desktop-e2e-harness/).
- **Shared UI and styling (StyleX):** [Shared UI](/features/shared-ui/).
- **Capture and recording:** [Screenshot capture flow](/features/screenshot-capture-flow/), [Recording pipeline](/desktop/recording-pipeline/), [Native cursor capture](/features/native-cursor-capture/) and [Overlay and shade windows](/desktop/overlay-and-shade-windows/) (activation policy).
- **Sign-in, environment schema and Console:** [Desktop browser sign-in](/features/desktop-browser-sign-in/), [Environment variables](/backend/environment-variables/) and [Admin mode](/features/admin-mode/).
- **Workspaces and the library:** [Workspaces](/features/workspaces/), [Moving items between workspaces](/features/moving-items-between-workspaces/), [Workspace setting overrides](/features/workspace-setting-overrides/) and [Library file names](/features/library-file-names/).
- **Webcam and editor:** [Webcam](/features/webcam/), [Video editor timeline](/features/video-editor-timeline/) and [Video editor background](/features/video-editor-background/).
- **UI map, catalog and flags:** [UI state catalog](/features/ui-state-catalog/) and [Analytics and flags](/desktop/analytics-and-flags/).
- **Image editor and text recognition:** [Image editor canvas](/features/image-editor-canvas/) and [Image text recognition warm-up](/features/image-text-recognition-warm-up/).

## Relevant hits

**Decision records (none is about speech or AI):**

- The text recognition decision (now in [Image text recognition warm-up](/features/image-text-recognition-warm-up/)): "The repository forbids install scripts and keeps native code to one patched npm module and in-house Swift helpers." Its decision is a port in main with a per-OS engine and an "unavailable" fallback, the closest structural precedent for a speech port.
- The flags decision ([Analytics and flags](/desktop/analytics-and-flags/)) and the UI map decision ([UI state catalog](/features/ui-state-catalog/)) govern how a captions toggle and a transcript panel would ship.

**Docs site (`apps/documentation/src/content/docs/`):**

- `marketing/ai-and-automation.md:35-36` (owner notes): "Transcription runtime: Parakeet, not Whisper. The owner already ships NVIDIA Parakeet TDT v3 (multilingual) in another product."
- `marketing/ai-and-automation.md:57`: "Local inference supports offline use but adds model download, hardware performance, and packaging work… A local-first library does not automatically mean offline AI."
- `marketing/ai-and-automation.md:115`: "transcription stays local. That split is consistent with 'local files, paid network layer.'"
- `marketing/ai-and-automation.md:170`: "Resolve pricing against the existing monetization ADR before assigning these capabilities to paid tiers."
- `backlog/product-growth.mdx:58`: P1 "Captions: Parakeet TDT v3 transcript with timestamps, correction, SRT/VTT export."
- `desktop/filesystem-first-monetization.mdx:148`: under "PAID — Kaipu Cloud / Pro": "Transcripción + resumen AI."
- `desktop/filesystem-first-monetization.mdx:152`: "Regla no-negociable: el valor pago vive en la capa de red/colaboración/hosting, nunca en features locales."
- `specs/2026-10-06-auto-polish-research.md:91`: "Only 'apply everything automatically', transcript or LLM work, and team presets are paid candidates."
- `specs/2026-10-06-auto-polish-research.md:330-331`: "Charging for a local automation conflicts with the monetization ADR ('never charge for local features')."
- `marketing/product-direction.md:153`: Cloud (individual) column includes "transcription."
- `backlog/free-tier-no-watermark.md:22-23`: "local features are free, the network layer is what is sold."

**Linear (team NIW2):**

- NIW2-530 (backlog), https://linear.app/niway/issue/NIW2-530/measure-parakeet-intra-op-threads-and-engine-warm-up-from-openwhispr: measures Parakeet thread count and engine warm-up. Its body is about the owner's other product (Yui), not Kaipu.
- NIW2-658 (unstarted), https://linear.app/niway/issue/NIW2-658/free-allowance-before-sign-in-3-conversations-with-ai-answers-then-the: a free AI allowance before sign-in. It is Yui, not Kaipu, but it is the nearest existing AI paywall pattern.

**Knowledge hub (`general-knowledge`, 13 files matched):**

- `desktop/local-speech-to-text.md` (commit cbb1905, 2026-09-26) is the main page. Its key sentences:
  - "An N-API speech addon cannot run inside Electron." `utilityProcess` "fails identically."
  - "So both families run as sidecars."
  - The transducer server "has **no VAD option at all**." A speech gate has to be built separately.
  - Model files are pinned by SHA-256, since "A version string is not identity."
- `desktop/native-dependencies.md:107` and `desktop/main-process-architecture.md:75` both point to this page for the sidecar rule and lifecycle.
- `README.md:32` and `desktop/README.md:23` index the page.
- `conventions/adr-pattern.md` (around line 110) cites the owner's other product's speech checkpoint benchmark as a measured ADR example.

## Contradictions or constraints

1. **Tier conflict (unresolved).** `filesystem-first-monetization.mdx:148` puts "Transcripción + resumen AI" in the paid tier. Its own rule at line 152 says paid value never lives in local features. The auto-polish spec calls transcript work a paid candidate. `ai-and-automation.md:115` says transcription stays local. A local Parakeet caption feature cannot be paid under the stated rule, so pricing is open until the monetization doc is reopened.
2. **"Monetization ADR" was not among the decision records.** The four docs that cite it link to `desktop/filesystem-first-monetization.mdx`, a Spanish design doc outside the decision records. No numbered record holds the "never charge for local features" rule.
3. **Repo rule against install-time downloads.** Root `CLAUDE.md`: "`bun install` is not allowed to compile code, download binaries, or run anything you have not read." A Parakeet sidecar binary and model must arrive through an explicit setup or pull step, not a dependency install. The hub asks for SHA-256 pinning of each model file.
4. **Offline and model download.** [Product philosophy](/desktop/product-philosophy/) puts recordings on the user's machine first and treats the cloud as a capability. A local model needs one download first, so the design must say what happens before that download and how the model is verified.
5. **Shape constraints for the feature.** A transcript panel needs ui-map entries and catalog states (`CLAUDE.md` and the [UI state catalog](/features/ui-state-catalog/)). `apps/kaipu-record/src/shared/**` may take only type imports from workspace packages, so the sidecar client cannot sit there with value imports. Gating should use a typed flag ([Analytics and flags](/desktop/analytics-and-flags/)).
6. **Engine constraint.** The hub says the transducer engine has no built-in speech gate, and a Parakeet design needs one upstream of the model.

## Nothing found in

- Decision records: no hits for whisper, parakeet, subtitle, caption, speech, STT, ASR, "AI" as a word, or model download.
- Docs-site `specs/` and `plans/`: no transcription spec or plan. Only the auto-polish research mentions it.
- Linear: no Kaipu issue about transcription, captions or subtitles, open or closed. The "whisper" query returned nothing. The other queries returned fuzzy title matches only (the "transcript" and "subtitle" hits were unrelated titles).
- Hub `conventions/` and `mobile/`: no transcription content beyond the ADR-pattern example.
