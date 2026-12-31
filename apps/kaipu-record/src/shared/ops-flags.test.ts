import { describe, expect, it } from "vitest";
import { opsFlagDecisionSchema } from "@kaipu/domain/schemas";
import { opsFlagsArg, parseOpsFlags, readOpsFlagsArg } from "./ops-flags";

describe("parseOpsFlags", () => {
  it("understands every decision the API can send", () => {
    for (const decision of opsFlagDecisionSchema.options) {
      expect(parseOpsFlags({ "synced-workspaces": decision })).toEqual({
        "synced-workspaces": decision,
      });
    }
  });

  it("drops flags this build does not know and values it does not understand", () => {
    expect(
      parseOpsFlags({ "from-the-future": "on", "synced-workspaces": true, "image-text": "off" }),
    ).toEqual({ "image-text": "off" });
  });

  it.each([null, undefined, "on", 3, ["on"]])("reads %j as no decision", (value) => {
    expect(parseOpsFlags(value)).toEqual({});
  });
});

describe("the launch argument", () => {
  it("round-trips the decisions", () => {
    const flags = { "synced-workspaces": "on", "workspace-directory": "off" } as const;
    expect(readOpsFlagsArg(["electron", opsFlagsArg(flags)])).toEqual(flags);
  });

  it("is empty when absent or malformed", () => {
    expect(readOpsFlagsArg(["electron"])).toEqual({});
    expect(readOpsFlagsArg(["--kaipu-ops-flags={oops"])).toEqual({});
  });
});
