import { describe, expect, it } from "vitest";
import type { LibraryVideo } from "../types";
import { canOpenInEditor } from "@renderer/features/editor/open-in-editor";
import { gateSyncedStates } from "./use-local-library";

const base = {
  id: "a",
  assetId: "a",
  kind: "screenshot",
  title: "a",
  durationSeconds: 0,
  thumbnailUrl: null,
} as unknown as LibraryVideo;

describe("gateSyncedStates (AC7)", () => {
  const list = [
    { ...base, assetId: "plain" },
    { ...base, assetId: "outside", outside: true, notInLibrary: true },
    { ...base, assetId: "waiting", notInLibrary: true, stillCopying: true },
  ] as LibraryVideo[];

  it("keeps everything in a shared library", () => {
    expect(gateSyncedStates(list, true)).toBe(list);
  });
  it("drops outside files and the new states otherwise", () => {
    const out = gateSyncedStates(list, false);
    expect(out.map((v) => v.assetId)).toEqual(["plain", "waiting"]);
    expect(out.every((v) => !v.notInLibrary && !v.stillCopying)).toBe(true);
  });
  it("blocks opening a still-copying or not-in-library item in the editor", () => {
    expect(canOpenInEditor(base)).toBe(true);
    expect(canOpenInEditor({ ...base, stillCopying: true })).toBe(false);
    expect(canOpenInEditor({ ...base, notInLibrary: true })).toBe(false);
  });
});
