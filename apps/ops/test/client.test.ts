import { describe, expect, it } from "vitest";
import { describeSessionFailure, SessionError } from "../web/api";
import { findOrCreateUser } from "../src/cf-access-plugin";

describe("findOrCreateUser", () => {
  it("re-reads after a failed create and continues with the existing user", async () => {
    const existing = { id: "user-1", email: "operator@example.com" };
    let reads = 0;
    const result = await findOrCreateUser(
      async () => (++reads === 1 ? null : existing),
      async () => {
        throw new Error("UNIQUE constraint failed: user.email");
      },
    );
    expect(result).toEqual(existing);
    expect(reads).toBe(2);
  });

  it("rethrows the create error when the re-read still finds no user", async () => {
    const failure = new Error("UNIQUE constraint failed: user.email");
    await expect(
      findOrCreateUser(
        async () => null,
        async () => {
          throw failure;
        },
      ),
    ).rejects.toBe(failure);
  });
});

describe("describeSessionFailure", () => {
  it("names configuration failures", () => {
    expect(
      describeSessionFailure(
        new SessionError(503, undefined, "Access is not configured", "access_not_configured"),
      ),
    ).toEqual({
      message: "Kaipu ops is not configured: Access is not configured.",
      canSignOut: false,
    });
    expect(
      describeSessionFailure(
        new SessionError(503, undefined, "BETTER_AUTH_SECRET is short", "not_configured"),
      ),
    ).toEqual({
      message: "Kaipu ops is not configured: BETTER_AUTH_SECRET is short.",
      canSignOut: false,
    });
  });

  it("does not call an auth outage unconfigured", () => {
    const result = describeSessionFailure(
      new SessionError(503, undefined, "The auth service is unavailable", "auth_unavailable"),
    );
    expect(result.message).toBe("Kaipu ops auth is unavailable. Reload the page to try again.");
    expect(result.message).not.toContain("not configured");
  });

  it("keeps the refused and sign-out cases", () => {
    expect(describeSessionFailure(new SessionError(403, "stranger@example.com"))).toEqual({
      message:
        "stranger@example.com is signed in through Access, but is not an operator of Kaipu ops.",
      canSignOut: true,
    });
    expect(describeSessionFailure(new SessionError(401))).toEqual({
      message: "Access did not identify you. Reload the page to try again.",
      canSignOut: false,
    });
  });
});
