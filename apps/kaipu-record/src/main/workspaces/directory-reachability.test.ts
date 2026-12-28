import { describe, expect, it } from "vitest";
import type { WireConnection } from "../cloud/workspace-directory-client";
import { reachabilityOf, stayedInside, type ReachabilityEnv } from "./directory-reachability";

const HOME = "/Users/me";
const drive = (
  over: Partial<Extract<WireConnection, { kind: "cloud-folder" }>> = {},
): WireConnection => ({
  kind: "cloud-folder",
  provider: "google-drive",
  account: "me@work.com",
  root: "My Drive",
  folder: "folder1/kaipu-assets",
  ...over,
});
const env = (over: Partial<ReachabilityEnv> & { present?: string[] } = {}): ReachabilityEnv => {
  const present = new Set(over.present ?? []);
  return {
    home: HOME,
    platform: "darwin",
    exists: async (path) => present.has(path),
    ...over,
  };
};
const ACCOUNT_ROOT = `${HOME}/Library/CloudStorage/GoogleDrive-me@work.com`;
const FOLDER = `${ACCOUNT_ROOT}/My Drive/folder1/kaipu-assets`;

describe("reachabilityOf", () => {
  it("macOS with the folder there: open, with the resolved path", async () => {
    expect(await reachabilityOf(drive(), env({ present: [ACCOUNT_ROOT, FOLDER] }))).toEqual({
      verdict: "open",
      path: FOLDER,
    });
  });
  it("macOS without the account root: install-drive", async () => {
    expect((await reachabilityOf(drive(), env())).verdict).toBe("install-drive");
  });
  it("macOS with the root but not the folder: waiting-sync", async () => {
    expect((await reachabilityOf(drive(), env({ present: [ACCOUNT_ROOT] }))).verdict).toBe(
      "waiting-sync",
    );
  });
  it("Linux, Windows and others: unsupported-platform, never touching the disk", async () => {
    const exists = async (): Promise<boolean> => {
      throw new Error("must not read the disk");
    };
    expect(await reachabilityOf(drive(), env({ platform: "linux", exists }))).toEqual({
      verdict: "unsupported-platform",
      platform: "linux",
    });
    expect(await reachabilityOf(drive(), env({ platform: "win32", exists }))).toEqual({
      verdict: "unsupported-platform",
      platform: "windows",
    });
    expect((await reachabilityOf(drive(), env({ platform: "freebsd", exists }))).platform).toBe(
      "other",
    );
  });
  it("a local entry: choose-copy", async () => {
    expect((await reachabilityOf({ kind: "local" }, env())).verdict).toBe("choose-copy");
  });
  it("another cloud provider: choose-copy", async () => {
    expect((await reachabilityOf(drive({ provider: "dropbox", root: "" }), env())).verdict).toBe(
      "choose-copy",
    );
    expect(
      (await reachabilityOf(drive({ provider: "icloud", root: "iCloud Drive" }), env())).verdict,
    ).toBe("choose-copy");
  });
  it.each([
    ["an account with a slash", { account: "me@work.com/../x" }],
    ["an account with a backslash", { account: "me\\x@work.com" }],
    ["an account with NUL", { account: "me\0@work.com" }],
    ["an account with dots-dots", { account: "a..b@work.com" }],
    ["an account that is not email-like", { account: "../../etc" }],
    ["an unknown root", { root: "Elsewhere" }],
    ["an empty root", { root: "" }],
    ["a folder with ..", { folder: "a/../../etc" }],
    ["a folder that is ..", { folder: ".." }],
    ["a folder with a leading slash", { folder: "/etc" }],
    ["a folder with a leading backslash", { folder: "\\etc" }],
    ["a folder with a leading tilde", { folder: "~/x" }],
    ["a folder with a drive letter", { folder: "C:/x" }],
    ["a folder with a backslash", { folder: "a\\..\\b" }],
    ["a folder with NUL", { folder: "a\0b" }],
  ])("%s: invalid, before any path is built or read", async (_name, over) => {
    const exists = async (): Promise<boolean> => {
      throw new Error("must not read the disk");
    };
    expect(await reachabilityOf(drive(over), env({ exists }))).toEqual({
      verdict: "invalid",
    });
  });
  it("accepts Shared drives and an empty folder (the root itself)", async () => {
    const root = `${ACCOUNT_ROOT}/Shared drives`;
    expect(
      await reachabilityOf(
        drive({ root: "Shared drives", folder: "" }),
        env({ present: [ACCOUNT_ROOT, root] }),
      ),
    ).toEqual({ verdict: "open", path: root });
  });
  it("accepts what the publisher emits for a Shared drives folder: empty root, folder under it", async () => {
    const path = `${ACCOUNT_ROOT}/Shared drives/Team/assets`;
    expect(
      await reachabilityOf(
        drive({ root: "", folder: "Shared drives/Team/assets" }),
        env({ present: [ACCOUNT_ROOT, path] }),
      ),
    ).toEqual({ verdict: "open", path });
  });
  it("an empty root stays invalid for any other folder", async () => {
    const exists = async (): Promise<boolean> => {
      throw new Error("must not read the disk");
    };
    for (const folder of [
      "Computers/Laptop/x",
      "Shared drivesX/a",
      "Shared drives",
      "Shared drives/",
      "",
    ]) {
      expect(await reachabilityOf(drive({ root: "", folder }), env({ exists }))).toEqual({
        verdict: "invalid",
      });
    }
  });
  it("dot and empty segments normalise and stay inside the root", async () => {
    const path = `${ACCOUNT_ROOT}/My Drive/a/b/c`;
    expect(
      await reachabilityOf(drive({ folder: "a/./b//c" }), env({ present: [ACCOUNT_ROOT, path] })),
    ).toEqual({ verdict: "open", path });
  });
  it("the containment check refuses a path outside its root", () => {
    const root = `${ACCOUNT_ROOT}/My Drive`;
    expect(stayedInside(root, `${root}/a/b`)).toBe(true);
    expect(stayedInside(root, root)).toBe(true);
    expect(stayedInside(root, `${ACCOUNT_ROOT}/Other`)).toBe(false);
    expect(stayedInside(root, `${root}/../Other`)).toBe(false);
    expect(stayedInside(root, "/etc/passwd")).toBe(false);
  });
  it("a probe that never answers is waiting-sync, not a hang", async () => {
    const never = (): Promise<boolean> => new Promise(() => undefined);
    expect((await reachabilityOf(drive(), env({ exists: never, probeMs: 10 }))).verdict).toBe(
      "waiting-sync",
    );
    const folderHangs = async (path: string): Promise<boolean> =>
      path === ACCOUNT_ROOT ? true : never();
    expect((await reachabilityOf(drive(), env({ exists: folderHangs, probeMs: 10 }))).verdict).toBe(
      "waiting-sync",
    );
  });
  it("shares one deadline across both probes instead of waiting twice", async () => {
    const started = Date.now();
    let calls = 0;
    const slow = (): Promise<boolean> => {
      calls += 1;
      if (calls === 1) return new Promise((resolve) => setTimeout(() => resolve(true), 25));
      return new Promise(() => undefined);
    };
    const result = await reachabilityOf(drive(), env({ exists: slow, probeMs: 40 }));
    expect(result.verdict).toBe("waiting-sync");
    expect(Date.now() - started).toBeLessThan(70);
  });
});
