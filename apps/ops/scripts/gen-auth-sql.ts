/**
 * Regenerates the SQL migration for the auth and features tables.
 *
 *   bun run gen:auth-sql
 *
 * Builds the same auth options as src/auth.ts against an empty in-memory SQLite database
 * (bun:sqlite wrapped as the minimal D1 surface Better Auth's D1 dialect needs) and prints
 * compileMigrations(). Review the diff before committing.
 */
import { Database } from "bun:sqlite";
import { getMigrations } from "better-auth/db/migration";
import { makeAuth } from "../src/auth";

const db = new Database(":memory:");
const stmt = (sql: string) => {
  let params: unknown[] = [];
  const s = {
    bind: (...p: unknown[]) => ((params = p), s),
    all: async () => ({
      results: db.query(sql).all(...(params as never[])),
      success: true,
      meta: {},
    }),
    run: async () => (db.query(sql).run(...(params as never[])), { success: true, meta: {} }),
    raw: async () => db.query(sql).values(...(params as never[])),
    first: async () => db.query(sql).get(...(params as never[])),
  };
  return s;
};
const d1 = { prepare: stmt, batch: async () => [], exec: async (q: string) => db.exec(q) };

const auth = makeAuth({
  DB: d1 as never,
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:8787",
  ACCESS_TEAM_DOMAIN: "https://schema-only.cloudflareaccess.com",
  ACCESS_AUD: "schema-only",
  OPERATOR_EMAILS: "",
});
const { compileMigrations } = await getMigrations(auth.options);
console.log(await compileMigrations());
