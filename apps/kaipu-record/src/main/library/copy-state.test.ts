import { describe, expect, it } from "vitest";
import { CopyState } from "./copy-state";

describe("CopyState pruning", () => {
  it("an ending listing keeps what an overlapping listing sampled, and drops what nobody saw", () => {
    const state = new CopyState();
    const sample = { size: 1, sampledAt: 0, copying: true };
    state.sample("/v/gone.mp4", sample);
    state.sample("/v/early.mp4", sample);
    const a = state.beginListing();
    state.sample("/v/x.mp4", sample); // A samples x
    const b = state.beginListing(); // B starts while A is still running
    state.sample("/v/y.mp4", sample); // B samples y only
    state.prune(a); // A ends first
    expect([...state.history.keys()].sort()).toEqual(["/v/x.mp4", "/v/y.mp4"]);
    state.prune(b);
    expect([...state.history.keys()]).toEqual(["/v/y.mp4"]);
  });
});
