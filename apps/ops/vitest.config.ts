import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { exportJWK, generateKeyPair } from "jose";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const access = await generateKeyPair("RS256", { extractable: true });
  const attacker = await generateKeyPair("RS256", { extractable: true });
  const publicJwk = {
    ...(await exportJWK(access.publicKey)),
    kid: "test",
    alg: "RS256",
    use: "sig",
  };
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            // The link to the API, which test/fake-api.ts answers.
            KAIPU_API_URL: "https://api.test",
            OPS_API_SECRET: "test-ops-api-secret-0123456789abcdef",
            OPS_ORIGIN: "http://localhost:8787",
            ACCESS_TEAM_DOMAIN: "https://test.cloudflareaccess.com",
            ACCESS_AUD: "test-aud",
            ACCESS_JWKS_JSON: JSON.stringify({ keys: [publicJwk] }),
            TEST_ACCESS_PRIVATE_JWK: JSON.stringify(await exportJWK(access.privateKey)),
            TEST_ATTACKER_PRIVATE_JWK: JSON.stringify(await exportJWK(attacker.privateKey)),
            OPERATOR_EMAILS: "operator@example.com",
          },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/fake-api.ts"],
    },
  };
});
