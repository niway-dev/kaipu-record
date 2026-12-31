import { describe, expect, it } from "vitest";

import { setPrefillEmail, takePrefillEmail } from "./auth-prefill";

describe("auth prefill", () => {
  it("hands the typed email over once, without storing it", () => {
    setPrefillEmail("ada@example.com");
    expect(takePrefillEmail()).toBe("ada@example.com");
    expect(takePrefillEmail()).toBeNull();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});
