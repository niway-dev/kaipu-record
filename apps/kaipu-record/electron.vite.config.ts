import { resolve } from "path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import stylexPostcss from "@stylexjs/postcss-plugin";

/**
 * StyleX experiment (shared @kaipu/ui components): the babel plugin compiles
 * stylex.create calls in the renderer, and the postcss plugin scans the same
 * sources to write the atomic CSS where a stylesheet says `@stylex;`
 * (dev/stylex-probe.css). babel.config.cjs exists only for the postcss
 * plugin's scanner; the renderer's real transform gets its plugins inline.
 */
const stylexBabel = [
  "@stylexjs/babel-plugin",
  {
    // Always false: it must MATCH the postcss scanner (babel.config.cjs,
    // dev:false) — with dev:true the transform emits different class
    // names than the sheet carries and dev renders unstyled.
    dev: false,
    runtimeInjection: false,
    treeshakeCompensation: true,
    unstable_moduleResolution: { type: "commonJS" },
  },
];

export default defineConfig({
  main: {
    // Externalize node_modules deps (electron-vite default) EXCEPT the workspace
    // packages main imports: the main process is Node, so it must not import a
    // workspace package's raw TypeScript at runtime. Bundling them in compiles the
    // TS into out/main. (@kaipu/domain: tag normalization in the library vault.)
    //
    // Note the PRELOAD bundle externalizes too and has no such escape hatch, which
    // is why `@shared/types` keeps its constants as literals rather than importing
    // them from a workspace package. See the comment on SHORTCUT_DEFINITIONS.
    plugins: [externalizeDepsPlugin({ exclude: ["@kaipu/i18n", "@kaipu/domain"] })],
    resolve: {
      alias: {
        "@shared": resolve("src/shared"),
      },
    },
  },
  preload: {
    resolve: {
      alias: {
        "@shared": resolve("src/shared"),
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer/src"),
        "@shared": resolve("src/shared"),
      },
    },
    plugins: [react({ babel: { plugins: [stylexBabel] } })],
    worker: {
      // Workers are single-file IIFE bundles, which cannot be split. The export worker reaches
      // `import("@mediabunny/aac-encoder")` (lib/aac-encoder.ts), so it is inlined there.
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
    css: {
      postcss: {
        plugins: [
          stylexPostcss({
            include: [
              "../../packages/ui/src/**/*.{ts,tsx}",
              "../../packages/tokens/stylex/*.stylex.ts",
              // The whole renderer: any screen may now use a @kaipu/ui
              // component, and a style the scanner does not see is a class the
              // sheet never defines (invariant 1 in backlog/stylex-migration).
              "src/renderer/src/**/*.{ts,tsx}",
            ],
          }),
        ],
      },
    },
  },
});
