import { describe, expect, it } from "vitest";
import { describeOpsError, inviteResultText, OpsApiError, parseAddresses } from "../web/people-api";

describe("people panel helpers", () => {
  it("splits comma and newline separated addresses, trimming and deduplicating", () => {
    expect(
      parseAddresses(" Ana@Example.com,\nbea@example.com, ana@example.com \n not-an-email"),
    ).toEqual([
      { raw: "Ana@Example.com", email: "ana@example.com", valid: true },
      { raw: "bea@example.com", email: "bea@example.com", valid: true },
      { raw: "not-an-email", email: "not-an-email", valid: false },
    ]);
    expect(parseAddresses(" , \n ")).toEqual([]);
  });

  it("names each invitation result in words", () => {
    expect(
      ["invited", "already_invited", "has_account", "blocked", "invalid"].map((result) =>
        inviteResultText(result as Parameters<typeof inviteResultText>[0]),
      ),
    ).toEqual([
      "Invited",
      "Already invited",
      "Already has an account",
      "Blocked",
      "Not a valid email address",
    ]);
  });

  it("describes ops API errors without upstream detail", () => {
    expect(describeOpsError(new OpsApiError(503, "api_not_linked"))).toContain("not linked");
    expect(describeOpsError(new OpsApiError(502, "api_failed"))).toContain("did not answer");
    expect(describeOpsError(new OpsApiError(403, "forbidden"))).toContain("no longer valid");
    expect(describeOpsError(new Error("secret upstream body"))).toBe(
      "Kaipu ops is unavailable. Try again shortly.",
    );
  });
});
