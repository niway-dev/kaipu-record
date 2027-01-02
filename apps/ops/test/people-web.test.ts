import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canRemovePlan,
  describeOpsError,
  grantPlan,
  OpsApiError,
  personFromPanel,
  planChangeText,
  planHistory,
  planHistorySummary,
  planResultMessage,
  planSourceText,
  planSummary,
  removePlan,
  storageText,
} from "../web/people-api";
import type { Person, PlanEvent, PlanSubscription } from "../web/people-api";
import { pathForSection, sectionFromPath } from "../web/panel-section";

const ana: Person = {
  id: "kaipu-ana",
  email: "ana@example.com",
  name: "Ana",
  subscription: null,
  storage: { usedBytes: 0, capacityBytes: 250_000_000 },
};

const pro: PlanSubscription = {
  plan: "pro",
  status: "active",
  provider: "manual",
  currentPeriodEnd: Date.UTC(2027, 2, 30),
  inForce: true,
  updatedAt: 10,
};

const event = (overrides: Partial<PlanEvent>): PlanEvent => ({
  id: "event-1",
  kind: "granted",
  source: "ops",
  plan: "pro",
  months: 3,
  periodStart: Date.UTC(2026, 0, 1),
  periodEnd: Date.UTC(2026, 3, 1),
  note: null,
  createdAt: Date.UTC(2026, 0, 1),
  ...overrides,
});

describe("people panel helpers", () => {
  afterEach(() => vi.restoreAllMocks());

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
    await expect(planHistory("kaipu-ana")).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });

    vi.mocked(globalThis.fetch).mockResolvedValue(Response.json({ nope: true }));
    await expect(planHistory("kaipu-ana")).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });

  it("reads the plan and storage Kaipu adds to a listed person, and nothing else", () => {
    const listed = { id: ana.id, email: ana.email, name: ana.name, status: "active" };
    const storage = { usedBytes: 180_000_000, capacityBytes: 250_000_000 };
    const meta = {
      subscription: { ...pro, currentPeriodEnd: null, extra: "drop" },
      storage: { ...storage, extra: "drop" },
      extra: "drop",
    };
    expect(personFromPanel({ ...listed, meta })).toEqual({
      ...ana,
      subscription: { ...pro, currentPeriodEnd: null },
      storage,
    });
    expect(personFromPanel({ ...listed, name: null, meta })?.name).toBe("ana@example.com");
  });

  it("shows no plan, rather than Free, when the server could not read it", () => {
    for (const meta of [
      null,
      undefined,
      {},
      { storage: ana.storage },
      { subscription: null },
      { subscription: { plan: "pro" }, storage: ana.storage },
    ]) {
      expect(personFromPanel({ ...ana, meta }), JSON.stringify(meta)).toBeNull();
    }
  });

  it("describes each subscription as Free or Pro with its reason", () => {
    expect(planSummary(null)).toEqual({ plan: "Free", detail: null });
    expect(planSummary({ ...pro, plan: "free", currentPeriodEnd: null })).toEqual({
      plan: "Free",
      detail: null,
    });
    expect(planSummary({ ...pro, currentPeriodEnd: null })).toEqual({
      plan: "Pro",
      detail: "No end date",
    });
    expect(planSummary(pro)).toEqual({ plan: "Pro", detail: "Until 30 Mar 2027" });
    expect(planSummary({ ...pro, provider: "stripe" })).toEqual({
      plan: "Pro",
      detail: "Until 30 Mar 2027 · stripe",
    });
    expect(planSummary({ ...pro, inForce: false })).toEqual({
      plan: "Free",
      detail: "Pro ended 30 Mar 2027",
    });
    expect(planSummary({ ...pro, inForce: false, status: "canceled" })).toEqual({
      plan: "Free",
      detail: "Pro canceled",
    });
    expect(planSummary({ ...pro, inForce: false, status: "past_due" })).toEqual({
      plan: "Free",
      detail: "Pro payment overdue",
    });
    expect(planSummary({ ...pro, inForce: false, status: "canceled", provider: "stripe" })).toEqual(
      {
        plan: "Free",
        detail: "Pro canceled · stripe",
      },
    );
  });

  it("offers Remove Pro only for an in-force manual Pro plan", () => {
    expect(canRemovePlan(null)).toBe(false);
    expect(canRemovePlan({ ...pro, plan: "free" })).toBe(false);
    expect(canRemovePlan({ ...pro, provider: "stripe" })).toBe(false);
    expect(canRemovePlan({ ...pro, inForce: false })).toBe(false);
    expect(canRemovePlan({ ...pro, status: "canceled", inForce: false })).toBe(false);
    expect(canRemovePlan(pro)).toBe(true);
  });

  it("prints storage in decimal units, with the cap when there is one", () => {
    expect(storageText({ usedBytes: 180_000_000, capacityBytes: 250_000_000 })).toBe(
      "180 MB of 250 MB",
    );
    expect(storageText({ usedBytes: 180_000_000, capacityBytes: null })).toBe("180 MB");
    expect(storageText({ usedBytes: 1_500_000_000, capacityBytes: 15_000_000_000 })).toBe(
      "1.5 GB of 15 GB",
    );
  });

  it("names each history change and source, keeping unknown sources", () => {
    expect(
      (["granted", "renewed", "revoked"] as const).map((kind) => planChangeText(kind)),
    ).toEqual(["Given", "Extended", "Removed"]);
    expect(planSourceText("ops")).toBe("Ops");
    expect(planSourceText("command")).toBe("Command");
    expect(planSourceText("paddle")).toBe("paddle");
  });

  it("summarizes extensions and total months given", () => {
    expect(planHistorySummary([])).toBeNull();
    expect(planHistorySummary([event({})])).toBe("Never extended. 3 months given in total.");
    expect(planHistorySummary([event({ months: 1 })])).toBe(
      "Never extended. 1 month given in total.",
    );
    expect(
      planHistorySummary([
        event({ id: "e2", kind: "renewed", months: 6 }),
        event({ id: "e1", months: 3 }),
      ]),
    ).toBe("Extended once. 9 months given in total.");
    expect(
      planHistorySummary([
        event({ id: "e3", kind: "renewed", months: 6 }),
        event({ id: "e2", kind: "renewed", months: 6 }),
        event({ id: "e1", months: 3 }),
      ]),
    ).toBe("Extended 2 times. 15 months given in total.");
    expect(
      planHistorySummary([
        event({ id: "e2", kind: "renewed", months: 6 }),
        event({ id: "e1", months: null }),
      ]),
    ).toBe("Extended once.");
    expect(
      planHistorySummary([
        event({ id: "e3", kind: "revoked", months: null }),
        event({ id: "e2", kind: "renewed", months: 6 }),
        event({ id: "e1", months: 3 }),
      ]),
    ).toBe("Extended once. 9 months given in total.");
    expect(planHistorySummary([event({ kind: "revoked", months: null })])).toBe("Never extended.");
  });

  it("names plan results and refusals in words", () => {
    expect(planResultMessage("granted")).toBe("Pro given.");
    expect(planResultMessage("renewed")).toBe("Pro extended.");
    expect(planResultMessage("revoked")).toBe("Pro removed.");
    expect(planResultMessage("changed")).toBe(
      "This account's plan changed meanwhile. Check it and try again.",
    );
    expect(planResultMessage("open_ended")).toBe("This account already has Pro with no end date.");
    expect(planResultMessage("provider_owned")).toBe(
      "This account's plan is managed by a payment provider. Change it there.",
    );
    expect(planResultMessage("not_found")).toBe("That account no longer exists.");
  });

  it("accepts an unknown history source and rejects an unknown kind", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        person: ana,
        events: [event({ source: "paddle" })],
        extra: "drop",
      }),
    );
    await expect(planHistory("kaipu ana")).resolves.toEqual({
      person: ana,
      events: [event({ source: "paddle" })],
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/ops/people/plan-history?id=kaipu%20ana",
      expect.objectContaining({ credentials: "same-origin" }),
    );

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ person: ana, events: [event({ kind: "bogus" as PlanEvent["kind"] })] }),
    );
    await expect(planHistory("kaipu-ana")).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });

  it("gives up on a request that never answers", async () => {
    const abort = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(abort.signal);
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_path, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("timed out")));
        }),
    );
    const pending = expect(
      grantPlan({ id: "kaipu-ana", months: 3, expectedUpdatedAt: null }),
    ).rejects.toMatchObject({ status: 0, code: "network_error" });
    abort.abort();
    await pending;
  });

  it("accepts every plan result and rejects an unknown one", async () => {
    for (const result of [
      "granted",
      "renewed",
      "open_ended",
      "changed",
      "provider_owned",
      "not_found",
    ]) {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ result }));
      await expect(
        grantPlan({ id: "kaipu-ana", months: 3, expectedUpdatedAt: null }),
        result,
      ).resolves.toBe(result);
    }
    for (const result of ["revoked", "changed", "provider_owned", "not_found"]) {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ result }));
      await expect(removePlan({ id: "kaipu-ana", expectedUpdatedAt: 1 }), result).resolves.toBe(
        result,
      );
    }
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ result: "weird" }));
    await expect(
      grantPlan({ id: "kaipu-ana", months: null, expectedUpdatedAt: null }),
    ).rejects.toMatchObject({ status: 200, code: "invalid_response" });
    await expect(removePlan({ id: "kaipu-ana", expectedUpdatedAt: 1 })).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });
});
