import { resolve } from "path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const sharedAlias = { "@shared": resolve("src/shared") };

/**
 * Pure-TS renderer tests that never touch the DOM, React, `setup.ts` or StyleX.
 * They run in the `renderer-node` project (node environment) for speed, and the
 * `renderer` project excludes the exact same globs so no file runs twice.
 * Tests that touch DOM globals, Testing Library, `window.electronAPI`, or the
 * setup stubs stay in `renderer` (jsdom). In particular, tests covering the
 * platform/DOM branches in recorder-engine.ts:439, canvas-geometry.ts:102,
 * overlay-keys.ts:16-18 and host-platform.ts:11 are audited: the host-platform
 * branch yields the same "darwin" default as `setup.ts`, while the other three
 * branches are kept in `renderer`.
 */
const rendererNodeGlobs = [
  "src/renderer/src/window-kind.test.ts",
  "src/renderer/src/features/analytics/report-error.test.ts",
  "src/renderer/src/features/control-bar/*.test.ts",
  "src/renderer/src/features/editor/!(paste-shortcut-label).test.ts",
  "src/renderer/src/features/library/*.test.ts",
  "src/renderer/src/features/library/media/!(heal-orphan-metadata).test.ts",
  "src/renderer/src/features/onboarding/!(onboarding-store).test.ts",
  "src/renderer/src/features/onboarding/demos/*.test.ts",
  "src/renderer/src/features/prepare/!(as-preparable).test.ts",
  "src/renderer/src/features/recording/!(capture-thumbnail|frame-size|recorder-engine.no-frame|recorder-store).test.ts",
  "src/renderer/src/features/recording-ready/!(use-floating-ready-card).test.ts",
  "src/renderer/src/features/screenshots/!(use-*).test.ts",
  "src/renderer/src/features/screenshots/annotations/!(base-crop|canvas-geometry|compositor|redaction|use-editor-scene).test.ts",
  "src/renderer/src/features/screenshots/canvas/!(fit-key|redaction-notice-store|use-canvas-viewport.menu|use-extents-compensation).test.ts",
  "src/renderer/src/features/screenshots/export/!(export-redaction-pixels|export-settings-store|image-encoder|pdf-offthread).test.ts",
  "src/renderer/src/features/screenshots/inspect/!(inspect-keys|pixel-buffer|use-inspect).test.ts",
  "src/renderer/src/features/screenshots/inspect/colors/!(use-colors).test.ts",
  "src/renderer/src/features/screenshots/overlay/!(overlay-keys|camera-preview).test.ts",
  "src/renderer/src/features/screenshots/text-selection/!(geometry.base-map).test.ts",
  "src/renderer/src/features/screenshots/theme/**/*.test.ts",
  "src/renderer/src/features/settings-controls/*.test.ts",
  "src/renderer/src/features/shortcuts/*.test.ts",
  "src/renderer/src/features/transcription/*.test.ts",
  "src/renderer/src/features/transcription/audio/!(run-transcription-job).test.ts",
  "src/renderer/src/features/updater/*.test.ts",
  "src/renderer/src/features/version-gate/*.test.ts",
  "src/renderer/src/features/video-editor/!(components|export|privacy|subtitles|webcam|zoom|cursor|annotations|editor-selection|filmstrip-controller|focus-inspector|joined-library|slide-assets|use-*).test.ts",
  "src/renderer/src/features/video-editor/components/!(preview-background).test.ts",
  "src/renderer/src/features/video-editor/components/inspector/*.test.ts",
  "src/renderer/src/features/video-editor/cursor/!(cursor-layer).test.ts",
  "src/renderer/src/features/video-editor/export/!(background-annotation-scale|compose-output-frame*|export-runner|gif-plan|gif-worker*|job-inputs|overlay-raster|use-*).test.ts",
  "src/renderer/src/features/video-editor/privacy/!(use-redaction-editing).test.ts",
  "src/renderer/src/features/video-editor/subtitles/**/*.test.ts",
  "src/renderer/src/features/video-editor/webcam/!(use-webcam-*).test.ts",
  "src/renderer/src/features/video-editor/zoom/!(use-*).test.ts",
  "src/renderer/src/features/watermark/*.test.ts",
  "src/renderer/src/features/workspaces/move/!(item-move-menu-place).test.ts",
  "src/renderer/src/lib/!(apply-theme|media-url).test.ts",
  "src/renderer/src/pages/editor/*.test.ts",
  "src/renderer/src/ui/!(use-transient-value).test.ts",
];

/**
 * The renderer renders @kaipu/ui components, whose styles are a compile-time
 * call: without this transform the module throws
 * "Unexpected 'stylex.defineVars' call at runtime" on import. Options match
 * electron.vite.config.ts and babel.config.cjs exactly — invariant 3 in
 * backlog/stylex-migration: every transform in the pipeline agrees, or they
 * produce different class names.
 */
const stylexBabel = [
  "@stylexjs/babel-plugin",
  {
    dev: false,
    runtimeInjection: false,
    treeshakeCompensation: true,
    unstable_moduleResolution: { type: "commonJS" },
  },
];

/**
 * One Vitest project per Electron process we test:
 *   - main:          pure logic (node environment)
 *   - renderer-node: pure-TS renderer logic (node environment)
 *   - renderer:      helpers + components (jsdom environment)
 * The preload process is intentionally untested (it is a thin IPC bridge).
 */
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text"],
      // `include` makes v8 report every matching source file, not just the ones a
      // test happened to import — so untested modules (e.g. recorder-engine) show
      // up as 0% instead of vanishing. (Vitest 4 dropped the old `all` flag.)
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.{test,spec}.{ts,tsx}",
        "src/**/*.d.ts",
        "src/**/index.ts", // barrels — re-exports only
        "src/preload/**", // thin IPC bridge, intentionally untested
        "src/renderer/src/main.tsx", // app entry
        "src/renderer/src/test/**", // test harness
        "src/shared/types/**", // type-only declarations
      ],
    },
    projects: [
      {
        resolve: { alias: sharedAlias },
        test: {
          name: "main",
          environment: "node",
          // Pure, DOM-free logic runs in the node project: main-process code, `shared/`,
          // and the Node-only E2E helpers (e.g. the ffprobe output parser). The `.e2e.ts`
          // Playwright specs are NOT matched here — they run under Playwright, not vitest.
          include: [
            "src/main/**/*.{test,spec}.ts",
            "src/shared/**/*.{test,spec}.ts",
            "e2e/helpers/**/*.{test,spec}.ts",
            "ui-catalog/**/*.test.ts",
          ],
        },
      },
      {
        resolve: {
          alias: {
            "@renderer": resolve("src/renderer/src"),
            ...sharedAlias,
          },
        },
        test: {
          name: "renderer-node",
          environment: "node",
          testTimeout: 20_000,
          include: rendererNodeGlobs,
        },
      },
      {
        plugins: [react({ babel: { plugins: [stylexBabel] } })],
        resolve: {
          alias: {
            "@renderer": resolve("src/renderer/src"),
            ...sharedAlias,
          },
        },
        test: {
          name: "renderer",
          environment: "jsdom",
          // Above Testing Library's asyncUtilTimeout (3 s, in test/setup.ts) so a
          // waiting query reports the element it could not find rather than
          // tripping vitest's generic "Test timed out" first. Component tests
          // here render a full editor under a parallel turbo run; 5 s was the
          // whole budget, which the StyleX transform pushed past.
          testTimeout: 20_000,
          include: ["src/renderer/**/*.{test,spec}.{ts,tsx}"],
          exclude: rendererNodeGlobs,
          setupFiles: ["src/renderer/src/test/setup.ts"],
        },
      },
    ],
  },
});
