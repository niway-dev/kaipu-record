import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const state = vi.hoisted(() => ({
  userData: "",
  defaultDir: "",
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => (name === "userData" ? state.userData : state.defaultDir),
  },
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: () => null,
  },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn(),
  },
  shell: { showItemInFolder: vi.fn() },
}));

vi.mock("../library/vault-location", () => ({
  defaultVaultDirectory: () => state.defaultDir,
  forgetCachedPreferences: vi.fn(),
}));

vi.mock("../infrastructure/settings-store", () => ({
  getAllLevelSettings: () => ({}),
  getAppSettings: () => ({ locale: "en" }),
  notifyOverridesChanged: vi.fn(),
  setOverridesSource: vi.fn(),
  updateAppSettings: vi.fn(),
}));

import { activeWorkspace, editWorkspace, initWorkspaces } from "./index";

describe("editWorkspace cloudFolderFeatures validation", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kaipu-edit-ws-"));
    state.userData = join(root, "userData");
    state.defaultDir = join(root, "default-vault");
    await mkdir(state.userData, { recursive: true });
    await mkdir(state.defaultDir, { recursive: true });
    await initWorkspaces();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("refuses a non-boolean cloudFolderFeatures or one combined with name/color as invalid-request", async () => {
    const id = activeWorkspace().id;
    expect(await editWorkspace({ id, cloudFolderFeatures: "yes" })).toEqual({
      ok: false,
      reason: "invalid-request",
    });
    expect(await editWorkspace({ id, cloudFolderFeatures: true, name: "Other" })).toEqual({
      ok: false,
      reason: "invalid-request",
    });
    expect(await editWorkspace({ id, cloudFolderFeatures: true, color: "rose" })).toEqual({
      ok: false,
      reason: "invalid-request",
    });
  });

  it("refuses an unknown workspace id as unknown and a plain local workspace as not-writable", async () => {
    expect(await editWorkspace({ id: "does-not-exist", cloudFolderFeatures: true })).toEqual({
      ok: false,
      reason: "unknown",
    });
    // Local defaultDir is not inside a cloud root (unless HOME itself is under CloudStorage).
    if (!state.defaultDir.startsWith(join(homedir(), "Library", "CloudStorage"))) {
      expect(await editWorkspace({ id: activeWorkspace().id, cloudFolderFeatures: true })).toEqual({
        ok: false,
        reason: "not-writable",
      });
    }
  });
});
