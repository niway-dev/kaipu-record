import { describe, expect, it } from "vitest";
import {
  DIRECTORY_MAX_SEEN_ON,
  mergeSeenOn,
  publishEntrySchema,
  type SeenOnLine,
} from "./workspace-directory";

const cloud = {
  kind: "cloud-folder",
  provider: "google-drive",
  account: "you@company.com",
  root: "My Drive",
  folder: "folder1/kaipu-assets",
} as const;
const base = { name: "Work", color: "sky", initials: "WK", connection: cloud };

describe("publishEntrySchema", () => {
  it("accepts a cloud folder and a local connection", () => {
    expect(publishEntrySchema.safeParse(base).success).toBe(true);
    expect(publishEntrySchema.safeParse({ ...base, connection: { kind: "local" } }).success).toBe(
      true,
    );
  });

  it("accepts an empty provider root and account (OneDrive, iCloud)", () => {
    const res = publishEntrySchema.safeParse({
      ...base,
      connection: { ...cloud, root: "", account: "" },
    });
    expect(res.success).toBe(true);
  });

  it("rejects an absolute provider root even when the account is empty", () => {
    const res = publishEntrySchema.safeParse({
      ...base,
      connection: { ...cloud, account: "", root: "/Users/x" },
    });
    expect(res.success).toBe(false);
  });

  it("rejects an empty name", () => {
    expect(publishEntrySchema.safeParse({ ...base, name: "" }).success).toBe(false);
  });

  it.each([
    "/Users/me/Drive",
    "../escape",
    "a/../b",
    "~/x",
    "~",
    "C:\\Users\\me",
    "C:/Users/me",
    "a\\b",
    "",
  ])("rejects the folder %j", (folder) => {
    const res = publishEntrySchema.safeParse({
      ...base,
      connection: { ...cloud, folder },
    });
    expect(res.success).toBe(false);
  });

  it("rejects an unknown provider", () => {
    const res = publishEntrySchema.safeParse({
      ...base,
      connection: { ...cloud, provider: "dropbox" },
    });
    expect(res.success).toBe(false);
  });

  it("rejects an absolute path in any other field", () => {
    for (const patch of [
      { name: "/Users/me/Work" },
      { connection: { ...cloud, root: "/Volumes/Drive" } },
      { connection: { ...cloud, account: "C:\\Users\\me" } },
    ]) {
      expect(publishEntrySchema.safeParse({ ...base, ...patch }).success).toBe(false);
    }
  });

  it.each([
    ["name", { name: "A: Work" }],
    ["account", { connection: { ...cloud, account: "Q:notes" } }],
    ["root", { connection: { ...cloud, root: "A: Work" } }],
    ["label", { seenOn: { installationId: "inst-0001", label: "Q:notes" } }],
  ])("accepts a colon after one letter in the %s field", (_field, patch) => {
    expect(publishEntrySchema.safeParse({ ...base, ...patch }).success).toBe(true);
  });

  it.each([
    ["name", (p: string) => ({ name: p })],
    ["account", (p: string) => ({ connection: { ...cloud, account: p } })],
    ["root", (p: string) => ({ connection: { ...cloud, root: p } })],
  ])("rejects a drive path in the %s field", (_field, patchFor) => {
    for (const path of ["C:\\Users\\x", "C:/Users/x"]) {
      expect(publishEntrySchema.safeParse({ ...base, ...patchFor(path) }).success).toBe(false);
    }
  });

  it.each([
    ["name", { name: "Wo\u0007rk" }],
    ["initials", { initials: "W\tK" }],
  ])("rejects a control character in the %s field", (_field, patch) => {
    expect(publishEntrySchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });

  it("rejects a color outside the palette and oversize strings", () => {
    expect(publishEntrySchema.safeParse({ ...base, color: "pink" }).success).toBe(false);
    expect(publishEntrySchema.safeParse({ ...base, name: "x".repeat(200) }).success).toBe(false);
  });
});

describe("mergeSeenOn", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");
  const line = (id: string, at: string): SeenOnLine => ({
    installationId: id,
    label: id,
    lastSeenAt: at,
  });

  it("adds a line, then refreshes the same installation instead of duplicating", () => {
    const once = mergeSeenOn([], { installationId: "inst-0001", label: "Laptop 1" }, now);
    const twice = mergeSeenOn(once, { installationId: "inst-0001", label: "Laptop one" }, now);
    expect(twice).toEqual([
      { installationId: "inst-0001", label: "Laptop one", lastSeenAt: now.toISOString() },
    ]);
  });

  it("keeps the most recent lines when over the cap", () => {
    const old = Array.from({ length: DIRECTORY_MAX_SEEN_ON }, (_, i) =>
      line(
        `inst-${String(i).padStart(4, "0")}`,
        `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
      ),
    );
    const out = mergeSeenOn(old, { installationId: "inst-new1", label: "New" }, now);
    expect(out).toHaveLength(DIRECTORY_MAX_SEEN_ON);
    expect(out.some((l) => l.installationId === "inst-new1")).toBe(true);
    expect(out.some((l) => l.installationId === "inst-0000")).toBe(false);
  });
});
