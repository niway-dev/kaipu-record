import { createRequire } from "node:module";
import path from "node:path";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);
const packageDir = (name: string): string => path.dirname(require.resolve(`${name}/package.json`));

// The workspace has two React versions (this app pins 19.2.3, the desktop 19.3.1), and packages
// with a React peer dependency can bind to either. Two copies in one test run break hooks, so
// every import of React resolves to this app's copy. Same arrangement as apps/web-hono.
const reactAliases = ["react", "react-dom"].flatMap((name) => [
  { find: new RegExp(`^${name}$`), replacement: packageDir(name) },
  { find: new RegExp(`^${name}/(.*)$`), replacement: `${packageDir(name)}/$1` },
]);

// `use-sync-external-store` is CommonJS and would bypass the React aliases above; see the shim.
const shim = path.resolve(import.meta.dirname, "src/test/shims/use-sync-external-store.ts");

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "server",
          include: ["tests/**/*.test.ts"],
          environment: "edge-runtime",
          testTimeout: 30_000,
          // Better Auth skips its origin checks under NODE_ENV=test, read once at import; a
          // deployment never does.
          env: { NODE_ENV: "development" },
          server: { deps: { inline: ["convex-test", "@convex-dev/better-auth"] } },
        },
      },
      {
        plugins: [
          // `stylex.create` is a compile-time call: without the plugin a component throws on import.
          viteReact({
            babel: {
              plugins: [
                [
                  "@stylexjs/babel-plugin",
                  {
                    dev: false,
                    runtimeInjection: false,
                    treeshakeCompensation: true,
                    unstable_moduleResolution: { type: "commonJS" },
                  },
                ],
              ],
            },
          }) as never,
        ],
        resolve: {
          alias: [
            ...reactAliases,
            { find: /^use-sync-external-store\/shim(\/with-selector)?$/, replacement: shim },
            { find: /^@\/(.*)$/, replacement: path.resolve(import.meta.dirname, "src/$1") },
          ],
          dedupe: ["react", "react-dom"],
        },
        test: {
          name: "web",
          include: ["src/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          // Run the packages bound to the other React copy through Vite so the aliases apply.
          server: { deps: { inline: [/use-intl/] } },
        },
      },
    ],
  },
});
