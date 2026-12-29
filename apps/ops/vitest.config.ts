import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { exportJWK, generateKeyPair } from "jose";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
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
          // Stands in for the API Worker, so the lookups cross a real service binding.
          workers: [
            {
              name: "kaipu-api",
              modules: true,
              compatibilityDate: "2026-07-15",
              script: `
                import { WorkerEntrypoint } from "cloudflare:workers";
                const users = [
                  { id: "kaipu-ana", email: "ana@example.com", name: "Ana" },
                  { id: "kaipu-bea", email: "bea@example.com", name: "Bea" },
                ];
                export class UserDirectory extends WorkerEntrypoint {
                  findByEmail(email) { return users.find((user) => user.email === email) ?? null; }
                  findByIds(ids) { return users.filter((user) => ids.includes(user.id)); }
                }
                export default { fetch: () => new Response(null, { status: 404 }) };
              `,
            },
          ],
          bindings: {
            TEST_MIGRATIONS: migrations,
            BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
            BETTER_AUTH_URL: "http://localhost:8787",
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
    test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/apply-migrations.ts"] },
  };
});
