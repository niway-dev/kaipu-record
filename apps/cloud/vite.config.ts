/**
 * The web app every Kaipu server hosts: a static build that Convex serves next to the API
 * (`convex/http.ts`), so pages and API are one origin.
 */
import path from "node:path";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/** The dev server injects inline scripts and styles that the built page's policy refuses. */
function withoutPolicyInDev(): Plugin {
  return {
    name: "kaipu:without-csp-in-dev",
    apply: "serve",
    transformIndexHtml: (html) =>
      html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, ""),
  };
}

/**
 * The catalog's `legal` namespace also holds the legal documents, which only the website shows,
 * and a JSON import keeps or drops a namespace whole. This keeps the three sign-up and sign-in
 * notices and nothing else.
 */
function legalNoticesOnly(): Plugin {
  return {
    name: "kaipu:legal-notices-only",
    enforce: "pre",
    transform(code, id) {
      if (!/\/i18n\/messages\/(en|es)\.json$/.test(id)) return;
      const messages = JSON.parse(code);
      const { signupNotice, googleSignupNotice, signinNotice } = messages.legal;
      messages.legal = { signupNotice, googleSignupNotice, signinNotice };
      return { code: JSON.stringify(messages), map: null };
    },
  };
}

export default defineConfig(({ mode }) => {
  // `convex dev` writes the local deployment's HTTP URL to `.env.local`. Only the proxy reads it:
  // nothing about the server is built into the bundle.
  // With a Vite app in the folder, the CLI names it `VITE_CONVEX_SITE_URL`.
  const env = loadEnv(mode, import.meta.dirname, "");
  const target = env.VITE_CONVEX_SITE_URL ?? env.CONVEX_SITE_URL ?? "http://127.0.0.1:3211";
  const proxy = { target, changeOrigin: true };

  return {
    plugins: [
      withoutPolicyInDev(),
      legalNoticesOnly(),
      tanstackRouter({ target: "react" }),
      viteReact({
        babel: {
          plugins: [
            [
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
            ],
          ],
        },
      }),
    ],
    resolve: {
      alias: { "@": path.resolve(import.meta.dirname, "src") },
      // The workspace has two React versions (the desktop app pins another), and a package with a
      // React peer dependency can bind to either. Two copies in one bundle break every hook.
      dedupe: ["react", "react-dom"],
    },
    build: {
      // A font or image inlined as `data:` would be refused by the page's policy.
      assetsInlineLimit: 0,
      // Not Vite's `assets`: `kaipu.app` serves these files next to the website's own `/assets/`.
      assetsDir: "app-assets",
    },
    server: { proxy: { "/api": proxy, "/.well-known": proxy } },
  };
});
