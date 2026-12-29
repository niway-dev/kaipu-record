import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hooks = vi.hoisted(() => ({ failReaddir: new Set<string>() }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      if (hooks.failReaddir.has(String(args[0]))) {
        throw Object.assign(new Error("EIO: mocked enumeration failure"), { code: "EIO" });
      }
      return actual.readdir(...args);
    },
  };
});

import { LibraryVault, META_DIR } from "./library-vault";
import { VaultTrash } from "./vault-trash";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-trash-enum-"));
});

afterEach(async () => {
  hooks.failReaddir.clear();
  await rm(root, { recursive: true, force: true });
});

describe("VaultTrash — entry enumeration failures", () => {
  it("keeps the entry when rollback cannot enumerate it instead of deleting unaccounted files", async () => {
    const dir = join(root, "vault");
    await mkdir(join(dir, META_DIR), { recursive: true });
    await writeFile(join(dir, "Demo.mp4"), "media bytes");
    await writeFile(
      join(dir, META_DIR, "Demo.json"),
      JSON.stringify({ sidecarVersion: 2, assetId: "asset-Demo", title: "Demo" }),
    );
    let entryDir = "";
    const trash = new VaultTrash(new LibraryVault(dir, "ws-test"), {
      deviceId: "device-test",
      workspaceId: "ws-test",
      hooks: {
        async after(step) {
          if (step !== "media-moved") return;
          const [entry] = await readdir(join(dir, META_DIR, "trash"));
          entryDir = join(dir, META_DIR, "trash", entry!);
          await writeFile(join(entryDir, "stray.txt"), "unaccounted");
          hooks.failReaddir.add(entryDir);
          throw Object.assign(new Error("locked"), { code: "EACCES" });
        },
      },
    });

    const [outcome] = await trash.trashItems([{ id: "Demo", assetId: "asset-Demo" }]);
    expect(outcome).toMatchObject({ ok: false, reason: "failed" });
    expect(await readFile(join(dir, "Demo.mp4"), "utf-8")).toBe("media bytes");
    expect(await readFile(join(entryDir, "stray.txt"), "utf-8")).toBe("unaccounted");
    expect(await readFile(join(entryDir, "manifest.json"), "utf-8")).toContain('"Demo"');
  });
});
