import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudCatalogEntry } from "@shared/types/library-item";
import { LibraryVault, META_DIR } from "../../library/library-vault";
import { downloadPartPath, runDownloadAttempt, type DownloadAttemptHooks } from "./download-runner";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const TRANSFER_ID = "22222222-2222-4222-8222-222222222222";

let root: string;
let vaultDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-download-"));
  vaultDir = join(root, "vault");
  await mkdir(vaultDir, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function shaBase64(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("base64");
}

function assetOf(bytes: Buffer, overrides: Partial<CloudCatalogEntry> = {}): CloudCatalogEntry {
  return {
    assetId: ASSET_ID,
    kind: "recording",
    title: "My clip",
    revisionId: "rev-1",
    contentType: "video/mp4",
    sizeBytes: bytes.length,
    contentSha256: shaBase64(bytes),
    durationSeconds: 3,
    hasThumbnail: false,
    derivedFromAssetId: null,
    autoUploadExcluded: false,
    createdAt: 1_700_000_000_000,
    lastVerifiedAt: 1_700_000_000_000,
    lastSeenLocalId: null,
    ...overrides,
  };
}

function makeHooks(controller = new AbortController()): {
  hooks: DownloadAttemptHooks;
  controller: AbortController;
  states: string[];
  progress: number[];
  setCancelled: (value: boolean) => void;
} {
  let cancelled = false;
  const states: string[] = [];
  const progress: number[] = [];
  const hooks: DownloadAttemptHooks = {
    setPreparing: () => {
      states.push("preparing");
    },
    setDownloading: () => {
      states.push("downloading");
    },
    setProgress: (bytes) => {
      progress.push(bytes);
      states.push("progress");
    },
    setVerifying: () => {
      states.push("verifying");
    },
    isCancelRequested: () => cancelled || controller.signal.aborted,
    signal: controller.signal,
  };
  return {
    hooks,
    controller,
    states,
    progress,
    setCancelled: (value: boolean) => {
      cancelled = value;
    },
  };
}

function streamResponse(bytes: Buffer, onPull?: () => void): Response {
  let offset = 0;
  const chunkSize = 4;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      onPull?.();
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(bytes.subarray(offset, offset + chunkSize)));
      offset += chunkSize;
    },
  });
  return new Response(body, { status: 200 });
}

function baseDeps(
  vault: LibraryVault,
  asset: CloudCatalogEntry,
  fetchFn: typeof fetch,
  extra: Partial<Parameters<typeof runDownloadAttempt>[2]> = {},
): Parameters<typeof runDownloadAttempt>[2] {
  return {
    resolve: async () => ({ kind: "ok", asset, vault }),
    downloadUrl: async () => ({
      asset: asset as never,
      downloadUrl: "https://dl.test/1",
      expiresAt: 1,
    }),
    fetch: fetchFn,
    fs: {
      statfs: async () => ({ bavail: 10_000_000, bsize: 4096 }),
    },
    isOnline: () => true,
    now: () => 1,
    progressThrottleMs: 0,
    ...extra,
  };
}

async function listFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await listFiles(path)));
    else found.push(path);
  }
  return found;
}

describe("runDownloadAttempt", () => {
  it("fails with disk-full before any byte or URL moves", async () => {
    const bytes = Buffer.from("video bytes");
    const vault = new LibraryVault(vaultDir, "ws");
    const fetchFn = vi.fn(async () => new Response(null, { status: 200 }));
    const downloadUrl = vi.fn(async () => {
      throw new Error("must not ask for a URL");
    });
    const { hooks } = makeHooks();
    const result = await runDownloadAttempt(
      { transferId: TRANSFER_ID, workspaceId: "ws", assetId: ASSET_ID },
      hooks,
      baseDeps(vault, assetOf(bytes), fetchFn as never, {
        downloadUrl,
        fs: { statfs: async () => ({ bavail: 1, bsize: 4096 }) },
      }),
    );
    expect(result).toEqual({ kind: "failed", error: "disk-full", retryable: false });
    expect(downloadUrl).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await listFiles(vaultDir)).toEqual([]);
  });

  it("verifies sha256 and size, deletes the .part and leaves no local item on mismatch", async () => {
    const expected = Buffer.from("expected bytes");
    const actual = Buffer.from("tampered bytes");
    const vault = new LibraryVault(vaultDir, "ws");
    const fetchFn = vi.fn(async () => streamResponse(actual));
    const { hooks } = makeHooks();
    const result = await runDownloadAttempt(
      { transferId: TRANSFER_ID, workspaceId: "ws", assetId: ASSET_ID },
      hooks,
      baseDeps(vault, assetOf(expected), fetchFn as never),
    );
    expect(result).toEqual({ kind: "failed", error: "integrity", retryable: false });
    expect(await listFiles(vaultDir)).toEqual([]);
    expect(await vault.list()).toEqual([]);
  });

  it("cancelling during the stream deletes the .part and leaves no item", async () => {
    const bytes = Buffer.from("0123456789abcdef");
    const vault = new LibraryVault(vaultDir, "ws");
    const control = makeHooks();
    const originalSetProgress = control.hooks.setProgress;
    control.hooks.setProgress = async (done) => {
      await originalSetProgress(done);
      if (done >= 4) control.setCancelled(true);
    };
    const fetchFn = vi.fn(async () => streamResponse(bytes));
    const result = await runDownloadAttempt(
      { transferId: TRANSFER_ID, workspaceId: "ws", assetId: ASSET_ID },
      control.hooks,
      baseDeps(vault, assetOf(bytes), fetchFn as never),
    );
    expect(result).toEqual({ kind: "cancelled" });
    expect(await listFiles(vaultDir)).toEqual([]);
    expect(await stat(join(root, "vault")).then(() => true)).toBe(true);
  });

  it("places only after verification, with no final file while bytes move", async () => {
    const bytes = Buffer.from("0123456789abcdef");
    const vault = new LibraryVault(vaultDir, "ws");
    const seenDuringStream: string[] = [];
    const fetchFn = vi.fn(async () =>
      streamResponse(bytes, () => {
        void listFiles(vaultDir).then((files) => {
          for (const file of files) seenDuringStream.push(file);
        });
      }),
    );
    const { hooks, states } = makeHooks();
    const result = await runDownloadAttempt(
      { transferId: TRANSFER_ID, workspaceId: "ws", assetId: ASSET_ID },
      hooks,
      baseDeps(vault, assetOf(bytes), fetchFn as never),
    );
    expect(result).toMatchObject({ kind: "done", localId: "My clip" });
    expect(seenDuringStream.some((file) => file.endsWith("My clip.mp4"))).toBe(false);
    expect(states.at(-1)).toBe("verifying");
    expect(await readFile(join(vaultDir, "My clip.mp4"))).toEqual(bytes);
    expect(await listFiles(vaultDir)).not.toContain(
      join(vaultDir, META_DIR, "tmp", `${TRANSFER_ID}.part`),
    );
  });

  it("writes the sidecar with the catalog assetId and suffixes a taken name", async () => {
    const bytes = Buffer.from("new video bytes");
    const vault = new LibraryVault(vaultDir, "ws");
    await writeFile(join(vaultDir, "My clip.mp4"), "existing stranger");
    const fetchFn = vi.fn(async () => streamResponse(bytes));
    const { hooks } = makeHooks();
    const result = await runDownloadAttempt(
      { transferId: TRANSFER_ID, workspaceId: "ws", assetId: ASSET_ID },
      hooks,
      baseDeps(vault, assetOf(bytes), fetchFn as never),
    );
    expect(result).toMatchObject({ kind: "done", localId: "My clip (2)" });
    expect(await readFile(join(vaultDir, "My clip.mp4"), "utf8")).toBe("existing stranger");
    expect(await readFile(join(vaultDir, "My clip (2).mp4"))).toEqual(bytes);
    const sidecar = JSON.parse(
      await readFile(join(vaultDir, META_DIR, "My clip (2).json"), "utf8"),
    ) as { assetId: string; title: string };
    expect(sidecar.assetId).toBe(ASSET_ID);
    expect(sidecar.title).toBe("My clip");
  });

  it("keeps the .part outside a synced vault and places it by rename", async () => {
    const bytes = Buffer.from("synced video bytes");
    const staging = join(root, "scratch", "tmp");
    await mkdir(staging, { recursive: true });
    const vault = new LibraryVault(vaultDir, "ws", undefined, null, staging);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sawPartInStaging = false;
    const fetchFn = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          await gate;
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    });
    const { hooks } = makeHooks();
    const pending = runDownloadAttempt(
      { transferId: TRANSFER_ID, workspaceId: "ws", assetId: ASSET_ID },
      hooks,
      baseDeps(vault, assetOf(bytes), fetchFn as never),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    sawPartInStaging = await stat(downloadPartPath(vault, TRANSFER_ID)).then(
      (info) => info.isFile(),
      () => false,
    );
    expect(await listFiles(vaultDir)).toEqual([]);
    expect(sawPartInStaging).toBe(true);
    release();
    const result = await pending;
    expect(result).toMatchObject({ kind: "done", localId: "My clip" });
    expect(
      await stat(downloadPartPath(vault, TRANSFER_ID)).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(await listFiles(vaultDir)).toContain(join(vaultDir, "My clip.mp4"));
  });

  it("renews the download URL on a 403 and restarts the stream", async () => {
    const bytes = Buffer.from("01234567");
    const vault = new LibraryVault(vaultDir, "ws");
    let calls = 0;
    const downloadUrl = vi.fn(async () => {
      calls += 1;
      return {
        asset: assetOf(bytes) as never,
        downloadUrl: `https://dl.test/${calls}`,
        expiresAt: 1,
      };
    });
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/1")) return new Response(null, { status: 403 });
      return streamResponse(bytes);
    });
    const { hooks } = makeHooks();
    const result = await runDownloadAttempt(
      { transferId: TRANSFER_ID, workspaceId: "ws", assetId: ASSET_ID },
      hooks,
      baseDeps(vault, assetOf(bytes), fetchFn as never, { downloadUrl }),
    );
    expect(result).toMatchObject({ kind: "done" });
    expect(downloadUrl).toHaveBeenCalledTimes(2);
    expect(await readFile(join(vaultDir, "My clip.mp4"))).toEqual(bytes);
  });
});
