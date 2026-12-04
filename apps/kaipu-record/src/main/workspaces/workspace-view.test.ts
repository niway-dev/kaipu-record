import { describe, expect, it } from "vitest";
import { toWorkspaceView } from "./workspace-view";

const entry = { id: "w-1", name: "Work", color: "sky" as const, path: "/v/work", addedAt: 0 };
const available = { state: "available" } as const;

describe("toWorkspaceView published", () => {
  it("carries the cached published flag, and omits it otherwise", () => {
    expect(
      toWorkspaceView({ ...entry, published: true, publishedBy: "u1" }, available, 0).published,
    ).toBe(true);
    expect(
      toWorkspaceView({ ...entry, published: true, publishedBy: "u1" }, available, 0).publishedBy,
    ).toBe("u1");
    expect("published" in toWorkspaceView(entry, available, 0)).toBe(false);
  });
});
