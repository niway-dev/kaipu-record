import { afterEach, describe, expect, it, vi } from "vitest";
import { dismissToast, getToasts, showToast, subscribeToasts } from "./toast-store";

afterEach(() => {
  for (const t of getToasts()) dismissToast(t.id);
  vi.useRealTimers();
});

describe("toast store", () => {
  it("adds a toast and notifies subscribers", () => {
    const listener = vi.fn();
    const unsub = subscribeToasts(listener);
    const id = showToast({ message: "hola" });
    expect(getToasts()).toHaveLength(1);
    expect(getToasts()[0]).toMatchObject({ id, message: "hola" });
    expect(listener).toHaveBeenCalled();
    unsub();
  });

  it("dismisses by id", () => {
    const id = showToast({ message: "chau" });
    dismissToast(id);
    expect(getToasts()).toHaveLength(0);
  });

  it("auto-dismisses after the duration", () => {
    vi.useFakeTimers();
    showToast({ message: "fugaz", durationMs: 5000 });
    expect(getToasts()).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    expect(getToasts()).toHaveLength(0);
  });

  it("keeps a retry action's callback", () => {
    const retry = vi.fn();
    showToast({ message: "falló", action: { label: "Reintentar", onClick: retry } });
    getToasts()[0].action?.onClick();
    expect(retry).toHaveBeenCalled();
  });

  it("calls onDismiss once on close or timer, and not when evicted", () => {
    const onDismiss = vi.fn();
    const id = showToast({ message: "sweep", onDismiss });
    dismissToast(id);
    dismissToast(id);
    expect(onDismiss).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    const timed = vi.fn();
    showToast({ message: "timed", onDismiss: timed, durationMs: 100 });
    vi.advanceTimersByTime(100);
    expect(timed).toHaveBeenCalledTimes(1);

    const dropped = vi.fn();
    showToast({ message: "dropped", onDismiss: dropped });
    showToast({ message: "2" });
    showToast({ message: "3" });
    showToast({ message: "4" });
    expect(dropped).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("keeps a sticky toast past its duration until it is dismissed", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const id = showToast({ message: "retry", sticky: true, durationMs: 100, onDismiss });
    vi.advanceTimersByTime(60_000);
    expect(getToasts().some((toast) => toast.id === id)).toBe(true);
    expect(onDismiss).not.toHaveBeenCalled();
    dismissToast(id);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("keeps a second action and its inert area attribute", () => {
    const first = vi.fn();
    const second = vi.fn();
    showToast({
      message: "Sweep finished",
      action: { label: "Undo all", onClick: first },
      secondAction: { label: "Open Trash", onClick: second },
      ui: { "data-ui-area": "library.sweepToast" },
    });
    const toast = getToasts()[0]!;
    expect(toast.secondAction?.label).toBe("Open Trash");
    expect(toast.ui?.["data-ui-area"]).toBe("library.sweepToast");
    toast.secondAction?.onClick();
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it("caps the stack at 3, dropping the oldest", () => {
    const ids = [1, 2, 3, 4].map((n) => showToast({ message: `t${n}` }));
    const visible = getToasts();
    expect(visible).toHaveLength(3);
    expect(visible.map((t) => t.message)).toEqual(["t2", "t3", "t4"]);
    // the dropped oldest id is gone
    expect(visible.some((t) => t.id === ids[0])).toBe(false);
  });
});
