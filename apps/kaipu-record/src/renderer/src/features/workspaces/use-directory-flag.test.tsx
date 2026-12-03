import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@renderer/features/analytics/use-flag", () => ({ useFlag: () => flag.on }));

import { useDirectoryFlag } from "./use-directory-flag";

describe("useDirectoryFlag", () => {
  it("tells main the flag once on mount and again when it changes", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    flag.on = false;
    const { rerender } = renderHook(() => useDirectoryFlag());
    expect(setFlag).toHaveBeenCalledTimes(1);
    expect(setFlag).toHaveBeenLastCalledWith(false);
    rerender();
    expect(setFlag).toHaveBeenCalledTimes(1);
    flag.on = true;
    rerender();
    expect(setFlag).toHaveBeenCalledTimes(2);
    expect(setFlag).toHaveBeenLastCalledWith(true);
  });
});
