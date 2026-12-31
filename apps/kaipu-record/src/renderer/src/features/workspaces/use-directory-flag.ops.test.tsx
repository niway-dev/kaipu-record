import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useDirectoryFlag } from "./use-directory-flag";

const api = window.electronAPI as { opsFlags: unknown };

afterEach(() => {
  api.opsFlags = {};
});

describe("useDirectoryFlag with an ops decision", () => {
  it.each([
    ["on", true],
    ["off", false],
  ])("%s is a resolved value, so main hears it without PostHog", (decision, value) => {
    const setFlag = vi.spyOn(window.electronAPI.workspaceDirectory, "setFlag").mockClear();
    api.opsFlags = { "workspace-directory": decision };
    renderHook(() => useDirectoryFlag());
    expect(setFlag).toHaveBeenCalledExactlyOnceWith(value);
  });
});
