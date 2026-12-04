import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const flag = vi.hoisted(() => ({ on: false, resolved: true }));
vi.mock("@renderer/features/analytics/use-flag", () => ({
  useFlagState: () => ({ value: flag.on, resolved: flag.resolved }),
}));

import { useDirectoryFlag } from "./use-directory-flag";

describe("useDirectoryFlag", () => {
  it("sends nothing before the flag resolves, so a window never sends false before true", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = false;
    flag.resolved = false;
    const { rerender } = renderHook(() => useDirectoryFlag());
    rerender();
    expect(setFlag).not.toHaveBeenCalled();
  });

  it("tells main when the flag turns on, and when it turns off again", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = false;
    flag.resolved = false;
    const { rerender } = renderHook(() => useDirectoryFlag());
    flag.on = true;
    flag.resolved = true;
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

  it("a flag that was on and becomes unresolved (disabled in PostHog) tells main false once", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = true;
    flag.resolved = true;
    const { rerender } = renderHook(() => useDirectoryFlag());
    expect(setFlag).toHaveBeenLastCalledWith(true);
    flag.on = false;
    flag.resolved = false;
    rerender();
    expect(setFlag).toHaveBeenCalledTimes(2);
    expect(setFlag).toHaveBeenLastCalledWith(false);
    rerender();
    expect(setFlag).toHaveBeenCalledTimes(2);
  });

  it("a window that mounts with the flag already on sends true once", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = true;
    flag.resolved = true;
    renderHook(() => useDirectoryFlag());
    expect(setFlag).toHaveBeenCalledTimes(1);
    expect(setFlag).toHaveBeenLastCalledWith(true);
  });

  it("a reloaded window whose flag resolved to false tells main false", () => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag");
    setFlag.mockClear();
    flag.on = false;
    flag.resolved = true;
    renderHook(() => useDirectoryFlag());
    expect(setFlag).toHaveBeenCalledTimes(1);
    expect(setFlag).toHaveBeenLastCalledWith(false);
  });
});
