import { describe, expect, it } from "vitest";
import { serverEnvSchema } from "./server";

const base = {
  DATABASE_URL: "postgres://local",
  CORS_ORIGIN: "a",
  BETTER_AUTH_SECRET: "s".repeat(32),
};

describe("serverEnvSchema ADMIN_USER_IDS", () => {
  it("is valid when missing", () => {
    expect(serverEnvSchema.parse(base).ADMIN_USER_IDS).toBeUndefined();
  });

  it("is valid when empty", () => {
    expect(serverEnvSchema.parse({ ...base, ADMIN_USER_IDS: "" }).ADMIN_USER_IDS).toBe("");
  });

  it("keeps a comma-separated value as written", () => {
    expect(serverEnvSchema.parse({ ...base, ADMIN_USER_IDS: "u1, u2" }).ADMIN_USER_IDS).toBe(
      "u1, u2",
    );
  });
});

const OPS_KEYS = [
  "CONSOLE_ADMIN_USER_IDS",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
  "OPERATOR_ACCESS_EMAIL",
] as const;

describe("serverEnvSchema ops panel settings", () => {
  it.each(OPS_KEYS)("keeps %s missing when absent", (key) => {
    expect(serverEnvSchema.parse(base)[key]).toBeUndefined();
  });

  it.each(OPS_KEYS)("keeps %s as an empty string when empty", (key) => {
    expect(serverEnvSchema.parse({ ...base, [key]: "" })[key]).toBe("");
  });

  it.each(OPS_KEYS)("keeps %s as written when set", (key) => {
    expect(serverEnvSchema.parse({ ...base, [key]: "value" })[key]).toBe("value");
  });

  it("keeps a comma-separated allowlist as written", () => {
    expect(
      serverEnvSchema.parse({ ...base, CONSOLE_ADMIN_USER_IDS: "u1, u2" }).CONSOLE_ADMIN_USER_IDS,
    ).toBe("u1, u2");
  });

  it("does not alias ADMIN_USER_IDS and CONSOLE_ADMIN_USER_IDS", () => {
    const parsed = serverEnvSchema.parse({ ...base, ADMIN_USER_IDS: "desktop-admin" });
    expect(parsed.CONSOLE_ADMIN_USER_IDS).toBeUndefined();
  });
});
