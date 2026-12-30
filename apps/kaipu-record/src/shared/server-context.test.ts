import { describe, expect, it } from "vitest";
import {
  DEFAULT_SERVER_CONTEXT,
  readServerContextArg,
  redactServer,
  resolveServerUploads,
  serverContextArg,
  serverIdentityStrings,
  typedAddressStrings,
  type ServerContext,
} from "./server-context";

const STUDIO: ServerContext = {
  kind: "custom",
  origin: "https://studio.example.com",
  name: "Studio (North)",
  webUrl: "https://web.studio-north.example",
  cloudUploads: true,
};

describe("resolveServerUploads", () => {
  it.each([
    ["custom", true, false, true],
    ["custom", true, true, true],
    ["custom", false, true, false],
    ["custom", null, true, false],
    ["kaipu-cloud", null, true, true],
    ["kaipu-cloud", null, false, false],
    ["kaipu-cloud", true, false, false],
    ["kaipu-cloud", true, true, true],
    ["kaipu-cloud", false, true, false],
  ] as const)("%s with capability %s and flag %s: %s", (kind, cloudUploads, flag, offered) => {
    expect(resolveServerUploads({ kind, cloudUploads }, flag)).toBe(offered);
  });
});

describe("the server argument main hands the preload", () => {
  it("survives the trip through process.argv", () => {
    expect(readServerContextArg(["electron", "--x", serverContextArg(STUDIO)])).toEqual(STUDIO);
  });

  it.each([[[]], [["--kaipu-server=%"]], [["--kaipu-server=%7B%22kind%22%3A%22other%22%7D"]]])(
    "falls back to Kaipu Cloud for %j",
    (argv) => {
      expect(readServerContextArg(argv)).toEqual(DEFAULT_SERVER_CONTEXT);
    },
  );
});

describe("redactServer", () => {
  it("replaces a server's address, host and name at any depth, and says only its kind", () => {
    const sent = redactServer(
      {
        message: "fetch https://studio.example.com/api failed for STUDIO.EXAMPLE.COM",
        page: "https://web.studio-north.example/auth on web.studio-north.example",
        stack: [{ context: "Studio (North) said no" }],
        count: 3,
      },
      "custom",
      serverIdentityStrings(STUDIO),
    );
    expect(sent).toEqual({
      message: "fetch [server]/api failed for [server]",
      page: "[server]/auth on [server]",
      stack: [{ context: "[server] said no" }],
      count: 3,
      server_kind: "custom",
    });
    expect(JSON.stringify(sent).toLowerCase()).not.toContain("studio");
  });

  it("keeps the product's name when a server still carries the default one", () => {
    const hidden = serverIdentityStrings({ ...STUDIO, name: "Kaipu" });
    const sent = redactServer({ product: "kaipu-recorder" }, "custom", hidden);
    expect(sent.product).toBe("kaipu-recorder");
  });

  it("replaces them in object keys too, and keeps the keys PostHog reads", () => {
    const sent = redactServer(
      {
        token: "public",
        distinct_id: "anon",
        $session_id: "s1",
        context: { "https://studio.example.com/api": 1, $set: { "studio.example.com": "x" } },
      },
      "custom",
      [...serverIdentityStrings(STUDIO), "token", "distinct", "session"],
    );
    expect(sent).toEqual({
      token: "public",
      distinct_id: "anon",
      $session_id: "s1",
      context: { "[server]/api": 1, $set: { "[server]": "x" } },
      server_kind: "custom",
    });
  });

  it("keeps the app's own keys when a server's name is one of their words", () => {
    const hidden = serverIdentityStrings({ ...STUDIO, name: "product" });
    const sent = redactServer({ product: "x", surface: "desktop" }, "custom", hidden);
    expect(Object.keys(sent)).toEqual(["product", "surface", "server_kind"]);
  });

  it("leaves this computer's own name alone", () => {
    expect(serverIdentityStrings({ origin: "http://localhost:3000", name: "" })).toEqual([
      "http://localhost:3000",
    ]);
  });
});

describe("typedAddressStrings", () => {
  it("hides the origin and host of an address as typed", () => {
    expect(typedAddressStrings("  Studio.Example.com/ ")).toEqual([
      "https://studio.example.com",
      "studio.example.com",
    ]);
  });

  // Hiding a half-typed word would blank it out of every later event.
  it.each(["kaipu", "", "http://[bad"])("hides nothing for %j", (typed) => {
    expect(typedAddressStrings(typed)).toEqual([]);
  });
});
