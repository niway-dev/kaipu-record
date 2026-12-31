import { describe, expect, it } from "vitest";
import type { WorkspaceConnection } from "@shared/types/workspaces";
import { buildEntryBody, toWireConnection } from "./directory-entry";

const drive: WorkspaceConnection = {
  provider: "google-drive",
  account: "you@company.com",
  mountKind: "file-provider",
  folder: "folder1/kaipu-assets",
  labelProvider: "google-drive",
  cloudFolderFeatures: false,
};
const seenOn = { installationId: "inst-1", label: "MacBook Pro · macOS" };

describe("toWireConnection", () => {
  it("is local without a connection", () => {
    expect(toWireConnection(undefined)).toEqual({ kind: "local" });
  });

  it("describes a Google Drive folder relative to My Drive", () => {
    expect(toWireConnection(drive)).toEqual({
      kind: "cloud-folder",
      provider: "google-drive",
      account: "you@company.com",
      root: "My Drive",
      folder: "folder1/kaipu-assets",
    });
  });

  it("publishes a Google Drive shared-drive folder with Shared drives as its root", () => {
    expect(
      toWireConnection({
        ...drive,
        labelProvider: "cloud-provider",
        folder: "Shared drives/Team/kaipu-assets",
      }),
    ).toEqual({
      kind: "cloud-folder",
      provider: "google-drive",
      account: "you@company.com",
      root: "Shared drives",
      folder: "Team/kaipu-assets",
    });
    // A bare "Shared drives/" with no drive or folder beneath it keeps root empty.
    expect(
      toWireConnection({
        ...drive,
        labelProvider: "cloud-provider",
        folder: "Shared drives/",
      }),
    ).toMatchObject({ root: "", folder: "Shared drives/" });
  });

  it("names iCloud Drive and an unknown provider's root", () => {
    expect(
      toWireConnection({
        ...drive,
        provider: "icloud",
        labelProvider: "icloud",
        account: "",
      }),
    ).toMatchObject({ provider: "icloud", root: "iCloud Drive" });
    expect(
      toWireConnection({
        ...drive,
        provider: "onedrive",
        labelProvider: "cloud-provider",
      }),
    ).toMatchObject({
      provider: "onedrive",
      root: "",
    });
  });

  it("falls back to local for a folder with a home, backslash or drive prefix", () => {
    for (const folder of ["~/x", "a\\b", "C:\\x", "C:/x", "\\\\host\\s"]) {
      expect(toWireConnection({ ...drive, folder })).toEqual({ kind: "local" });
    }
  });

  it("falls back to local rather than send an absolute or escaping folder", () => {
    expect(
      toWireConnection({
        ...drive,
        folder: "/Users/me/Library/CloudStorage/x",
      }),
    ).toEqual({
      kind: "local",
    });
    expect(toWireConnection({ ...drive, folder: "a/../../b" })).toEqual({
      kind: "local",
    });
  });
});

describe("buildEntryBody", () => {
  it("carries name, color, initials, connection and this installation's seen-on", () => {
    const body = buildEntryBody({ name: "Work", color: "blue", initials: "WK" }, drive, seenOn);
    expect(body).toEqual({
      name: "Work",
      color: "blue",
      initials: "WK",
      connection: toWireConnection(drive),
      seenOn,
    });
  });

  it("derives initials when the entry has none, and never serializes a path", () => {
    const body = buildEntryBody({ name: "Side Project", color: "amber" }, undefined, seenOn);
    expect(body.initials).toBe("SP");
    const json = JSON.stringify(buildEntryBody({ name: "Work", color: "blue" }, drive, seenOn));
    expect(json).not.toMatch(/\/Users|\/Library|CloudStorage|\/home|[A-Z]:\\/);
  });
});
