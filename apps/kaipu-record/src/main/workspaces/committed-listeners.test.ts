import { describe, expect, it, vi } from "vitest";
import { CommittedListeners } from "./committed-listeners";

describe("CommittedListeners", () => {
  it("runs every listener even when one throws, and logs it", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const listeners = new CommittedListeners();
    const after = vi.fn();
    listeners.add(() => {
      throw new Error("boom");
    });
    listeners.add(after);
    expect(() => listeners.run()).not.toThrow();
    expect(after).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});
