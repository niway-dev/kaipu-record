import { describe, expect, it, vi } from "vitest";
import {
  describeOpsError,
  inviteResultText,
  listPeople,
  OpsApiError,
  parseAddresses,
} from "../web/people-api";
import { pathForSection, sectionFromPath } from "../web/panel-section";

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

  it("marks the addresses the API rejects as invalid", () => {
    expect(parseAddresses("ana@example..com, ana@example.c, ok@example.co")).toEqual([
      { raw: "ana@example..com", email: "ana@example..com", valid: false },
      { raw: "ana@example.c", email: "ana@example.c", valid: false },
      { raw: "ok@example.co", email: "ok@example.co", valid: true },
    ]);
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
    expect(describeOpsError(new OpsApiError(400, "invalid_request"))).toContain("not accepted");
    expect(describeOpsError(new OpsApiError(200, "invalid_response"))).toContain("unexpected");
    expect(describeOpsError(new OpsApiError(403, "forbidden"))).toContain("no longer valid");
    expect(describeOpsError(new Error("secret upstream body"))).toBe(
      "Kaipu ops is unavailable. Try again shortly.",
    );
  });

  it("keeps the panel section fully controlled from the path", () => {
    expect(sectionFromPath("/")).toBe("features");
    expect(sectionFromPath("/people")).toBe("people");
    expect(sectionFromPath("/people/")).toBe("people");
    expect(sectionFromPath("/anything")).toBe("features");
    expect(pathForSection("people")).toBe("/people");
    expect(pathForSection("features")).toBe("/");
  });

  it("rejects a 200 answer whose body is not the expected JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>", { status: 200 }));
    await expect(listPeople({})).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });

    vi.mocked(globalThis.fetch).mockResolvedValue(Response.json({ nope: true }));
    await expect(listPeople({})).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });

  it("keeps only the declared fields from a valid answer", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        people: [
          {
            id: "kaipu-ana",
            email: "ana@example.com",
            name: "Ana",
            createdAt: 1,
            blocked: false,
            extra: "drop",
          },
        ],
        nextCursor: null,
        extra: "drop",
      }),
    );
    await expect(listPeople({})).resolves.toEqual({
      people: [
        {
          id: "kaipu-ana",
          email: "ana@example.com",
          name: "Ana",
          createdAt: 1,
          blocked: false,
        },
      ],
      nextCursor: null,
    });
  });
});
