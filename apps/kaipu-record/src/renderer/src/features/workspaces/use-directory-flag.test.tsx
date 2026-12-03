import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@renderer/features/analytics/use-flag", () => ({ useFlag: () => flag.on }));

import { useDirectoryFlag } from "./use-directory-flag";

describe("useDirectoryFlag", () => {
  it("sends nothing while the flag is off at mount, so a window never sends false before true", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = false;
    const { rerender } = renderHook(() => useDirectoryFlag());
    rerender();
    expect(setFlag).not.toHaveBeenCalled();
  });

  it("tells main when the flag turns on, and when it turns off again", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = false;
    const { rerender } = renderHook(() => useDirectoryFlag());
    flag.on = true;
    rerender();
    expect(setFlag).toHaveBeenCalledTimes(1);
    expect(setFlag).toHaveBeenLastCalledWith(true);
    rerender();
    expect(setFlag).toHaveBeenCalledTimes(1);
    flag.on = false;
    rerender();
    expect(setFlag).toHaveBeenCalledTimes(2);
    expect(setFlag).toHaveBeenLastCalledWith(false);
  });

  it("a window that mounts with the flag already on sends true once", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = true;
    renderHook(() => useDirectoryFlag());
    expect(setFlag).toHaveBeenCalledTimes(1);
    expect(setFlag).toHaveBeenLastCalledWith(true);
  });
});
