import { describe, expect, it, vi } from "vitest";
import { takeNoticesFor } from "./sign-in-methods";

describe("takeNoticesFor", () => {
  it("reports and clears a pending credential-dropped notice", async () => {
    const store = { consumeVerificationValue: vi.fn().mockResolvedValue({ id: "ver-1" }) };
    await expect(takeNoticesFor(store, "user-1")).resolves.toEqual({
      data: { credentialDropped: true },
      error: null,
    });
    expect(store.consumeVerificationValue).toHaveBeenCalledWith("notice:credential-dropped:user-1");
  });

  it("reports nothing when there is no notice", async () => {
    const store = { consumeVerificationValue: vi.fn().mockResolvedValue(null) };
    await expect(takeNoticesFor(store, "user-1")).resolves.toEqual({
      data: { credentialDropped: false },
      error: null,
    });
  });
});
