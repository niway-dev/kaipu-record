import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "edge-runtime",
    testTimeout: 30_000,
    // Better Auth skips its origin checks under NODE_ENV=test, read once at import; a
    // deployment never does.
    env: { NODE_ENV: "development" },
    server: { deps: { inline: ["convex-test", "@convex-dev/better-auth"] } },
  },
});
