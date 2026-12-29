import { describe, expect, it, vi } from "vitest";
import type { LibraryVault } from "../../library/library-vault";
import { createSourcePort, type SourceVaultResult } from "./source-port";

function fakeVault(overrides: Partial<Record<string, unknown>> = {}) {
  const item = {
    id: "Demo",
    assetId: "asset-1",
    kind: "recording",
    title: "Demo take",
    durationSeconds: 3,
    derivedFromAssetId: null,
    filePath: "/vault/Demo.mp4",
    metadataIssue: undefined,
    stillCopying: undefined,
    evicted: undefined,
    ...overrides,
  };
  const vault = {
    describe: vi.fn(async (id: string) => (id === "Demo" ? item : null)),
    resolveAssetId: vi.fn(async (assetId: string) => (assetId === "asset-1" ? "Demo" : null)),
    evictedAmong: vi.fn(async () => new Set<string>()),
    thumbnailPath: (id: string) => `/vault/.kaipu/${id}.jpg`,
  };
  return { vault: vault as unknown as LibraryVault, mocks: vault };
}

describe("createSourcePort", () => {
  it("returns workspace-unavailable before touching a vault that is unavailable or unverified", async () => {
    for (const kind of ["unavailable", "unverified"] as const) {
      const resolveVault = vi.fn(async (): Promise<SourceVaultResult> => ({ kind }));
      const uploadMode = vi.fn(async () => "manual" as const);
      const port = createSourcePort({ uploadMode, resolveVault });
      await expect(port.inspect("ws1", "Demo")).resolves.toEqual({
        kind: "workspace-unavailable",
      });
      await expect(port.resolve("ws1", "asset-1")).resolves.toEqual({
        kind: "workspace-unavailable",
      });
      expect(uploadMode).toHaveBeenCalledWith("ws1");
      expect(resolveVault).toHaveBeenCalledWith("ws1");
    }
  });

  it("refuses local-only workspaces before resolving the vault", async () => {
    const resolveVault = vi.fn(
      async (): Promise<SourceVaultResult> => ({
        kind: "unavailable",
      }),
    );
    const port = createSourcePort({
      uploadMode: async () => "local-only",
      resolveVault,
    });
    await expect(port.inspect("ws1", "Demo")).resolves.toEqual({ kind: "local-only" });
    await expect(port.resolve("ws1", "asset-1")).resolves.toEqual({ kind: "local-only" });
    expect(resolveVault).not.toHaveBeenCalled();
  });

  it("inspects and resolves through a verified vault", async () => {
    const { vault, mocks } = fakeVault();
    const port = createSourcePort({
      uploadMode: async () => "manual",
      resolveVault: async () => ({ kind: "ok", vault }),
    });
    await expect(port.inspect("ws1", "Demo")).resolves.toEqual({
      kind: "ok",
      assetId: "asset-1",
    });
    await expect(port.resolve("ws1", "asset-1")).resolves.toMatchObject({
      kind: "ok",
      source: {
        workspaceId: "ws1",
        assetId: "asset-1",
        localId: "Demo",
        filePath: "/vault/Demo.mp4",
        thumbnailPath: "/vault/.kaipu/Demo.jpg",
      },
    });
    expect(mocks.resolveAssetId).toHaveBeenCalledWith("asset-1");
  });
});
