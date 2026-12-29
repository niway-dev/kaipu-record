import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { useTransferCommands } from "./use-transfer-commands";

afterEach(() => {
  for (const toast of getToasts()) dismissToast(toast.id);
  vi.clearAllMocks();
});

describe("useTransferCommands", () => {
  it("refuses to switch upload mode when the workspace is unknown, without touching global settings", async () => {
    const updateSettings = vi.spyOn(window.electronAPI, "updateSettings");
    const setOverride = vi.spyOn(window.electronAPI.settingsScope, "setOverride");
    const { result } = renderHook(() => useTransferCommands());

    let ok = true;
    await act(async () => {
      ok = await result.current.switchManual(null);
    });

    expect(ok).toBe(false);
    expect(updateSettings).not.toHaveBeenCalled();
    expect(setOverride).not.toHaveBeenCalled();
    expect(getToasts().at(-1)?.message).toBe("Couldn't switch this workspace to Manual upload.");
  });
});
