import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForApplyWithin } from "./sweep-apply-wait";

afterEach(() => vi.useRealTimers());

describe("waitForApplyWithin", () => {
  it("returns true immediately when there is no wait", async () => {
    await expect(waitForApplyWithin(null)).resolves.toBe(true);
  });

  it("returns true when the wait finishes in time and false on the deadline", async () => {
    vi.useFakeTimers();
    await expect(waitForApplyWithin(async () => {}, 1000)).resolves.toBe(true);
    const stalled = waitForApplyWithin(() => new Promise<void>(() => {}), 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(stalled).resolves.toBe(false);
  });
});
