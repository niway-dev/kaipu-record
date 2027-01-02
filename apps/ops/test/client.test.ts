import { afterEach, describe, expect, it, vi } from "vitest";
import { describeSessionFailure, openSession, SessionError } from "../web/api";

describe("openSession", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads the operator email from GET /api/ops/session", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ email: "operator@example.com" }));
    await expect(openSession()).resolves.toEqual({ email: "operator@example.com" });
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/ops/session",
      expect.objectContaining({ credentials: "same-origin" }),
    );
    expect(fetchSpy.mock.calls[0]?.[1]).not.toHaveProperty("method");
  });

  it("keeps the refused email for the stylized refusal page", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: "forbidden", email: "stranger@example.com" }, { status: 403 }),
    );
    const error = await openSession().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionError);
    expect(error).toMatchObject({
      status: 403,
      email: "stranger@example.com",
      code: "forbidden",
    });
  });

  it("turns a network failure into a session failure", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    await expect(openSession()).rejects.toMatchObject({ status: 0 });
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
  });

  it("does not call a generic outage unconfigured", () => {
    const result = describeSessionFailure(
      new SessionError(503, undefined, "The service is unavailable", "unavailable"),
    );
    expect(result.message).toBe("Kaipu ops is unavailable: The service is unavailable.");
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
