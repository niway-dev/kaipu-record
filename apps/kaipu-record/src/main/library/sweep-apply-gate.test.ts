import { afterEach, describe, expect, it, vi } from "vitest";
import { SweepApplyQuitGate, type SweepApplyGate } from "./sweep-apply-gate";

afterEach(() => vi.useRealTimers());

function fakeGate(pending: boolean, wait: () => Promise<void>): SweepApplyGate {
  return { hasPending: () => pending, wait };
}

describe("SweepApplyQuitGate", () => {
  it("holds quit until the apply finishes, then proceeds once", async () => {
    let release!: () => void;
    const done = new Promise<void>((resolve) => (release = resolve));
    const proceed = vi.fn();
    const gate = new SweepApplyQuitGate({
      gate: () => fakeGate(true, () => done),
      proceed,
    });
    expect(gate.holdIfPending()).toBe(true);
    expect(gate.holdIfPending()).toBe(true);
    expect(proceed).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(proceed).toHaveBeenCalledTimes(1));
  });

  it("releases quit after the deadline and lets the next quit pass", async () => {
    vi.useFakeTimers();
    const proceed = vi.fn();
    const gate = new SweepApplyQuitGate({
      gate: () => fakeGate(true, () => new Promise<void>(() => {})),
      proceed,
      timeoutMs: 1000,
    });
    expect(gate.holdIfPending()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(gate.holdIfPending()).toBe(false);
  });

  it("does not hold when nothing is pending and bounds the update-install wait", async () => {
    vi.useFakeTimers();
    const proceed = vi.fn();
    const idle = new SweepApplyQuitGate({
      gate: () => fakeGate(false, async () => {}),
      proceed,
    });
    expect(idle.holdIfPending()).toBe(false);
    await expect(idle.waitBeforeUpdateInstall()).resolves.toBeUndefined();

    const stalled = new SweepApplyQuitGate({
      gate: () => fakeGate(true, () => new Promise<void>(() => {})),
      proceed,
      timeoutMs: 1000,
    });
    const waiting = stalled.waitBeforeUpdateInstall();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(waiting).resolves.toBeUndefined();
  });
});
