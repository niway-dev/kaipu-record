import { describe, expect, it } from "vitest";
import {
  acceleratorKeys,
  captureShortcut,
  conflictingAction,
  formatAccelerator,
} from "./keyboard-accelerator";

function event(
  over: Partial<Parameters<typeof captureShortcut>[0]>,
): Parameters<typeof captureShortcut>[0] {
  return {
    code: "KeyC",
    key: "c",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  };
}

describe("captureShortcut", () => {
  it("captures Command+Control+letter", () => {
    expect(captureShortcut(event({ code: "KeyC", metaKey: true, ctrlKey: true }))).toEqual({
      accelerator: "Command+Control+C",
      label: "⌃⌘C",
    });
  });

  it("captures digits and extra modifiers", () => {
    expect(
      captureShortcut(event({ code: "Digit2", key: "2", metaKey: true, altKey: true })),
    ).toEqual({
      accelerator: "Command+Alt+2",
      label: "⌥⌘2",
    });
  });

  it("rejects a combo without Command or Control", () => {
    expect(captureShortcut(event({ code: "KeyC", shiftKey: true, altKey: true }))).toBeNull();
  });

  it("rejects a modifier-only press", () => {
    expect(captureShortcut(event({ code: "MetaLeft", key: "Meta", metaKey: true }))).toBeNull();
  });

  it("rejects unsupported keys (v1 = letters/digits only)", () => {
    expect(captureShortcut(event({ code: "Period", key: ".", metaKey: true }))).toBeNull();
  });
});

describe("formatAccelerator", () => {
  it.each([
    ["Command+Control+C", "darwin", "⌃⌘C"],
    ["Command+Control+S", "darwin", "⌃⌘S"],
    ["Control+Alt+C", "darwin", "⌃⌥C"],
    ["Control+Alt+Shift+Command+K", "darwin", "⌃⌥⇧⌘K"],
    ["CommandOrControl+Shift+1", "darwin", "⇧⌘1"],
    ["Control+Alt+C", "win32", "Ctrl+Alt+C"],
    ["Shift+Alt+Control+X", "win32", "Ctrl+Alt+Shift+X"],
    ["Command+Control+K", "win32", "Ctrl+Win+K"],
    ["CommandOrControl+Shift+1", "win32", "Ctrl+Shift+1"],
  ])(
    "renders %s on %s as %s (modifier order, glyphs on macOS, text on Windows)",
    (acc, platform, label) => {
      expect(formatAccelerator(acc, platform)).toBe(label);
    },
  );

  it("defaults to the bridge's platform (darwin in the test stub)", () => {
    expect(formatAccelerator("Control+Alt+C")).toBe(formatAccelerator("Control+Alt+C", "darwin"));
  });
});

describe("captureShortcut on Windows", () => {
  it("captures Ctrl+Alt+letter with a text label", () => {
    expect(captureShortcut(event({ code: "KeyC", ctrlKey: true, altKey: true }), "win32")).toEqual({
      accelerator: "Control+Alt+C",
      label: "Ctrl+Alt+C",
    });
  });

  it("rejects a combo that uses the Windows key, which the OS reserves", () => {
    expect(captureShortcut(event({ code: "KeyC", metaKey: true }), "win32")).toBeNull();
    expect(
      captureShortcut(event({ code: "KeyC", metaKey: true, ctrlKey: true }), "win32"),
    ).toBeNull();
  });
});

describe("acceleratorKeys", () => {
  it("returns one keycap per key on macOS, modifiers first", () => {
    expect(acceleratorKeys("Command+Shift+1", "darwin")).toEqual(["⇧", "⌘", "1"]);
  });

  it("returns one keycap per key on Windows, in Ctrl, Alt, Shift, Win order", () => {
    expect(acceleratorKeys("Control+Alt+1", "win32")).toEqual(["Ctrl", "Alt", "1"]);
  });
});

describe("conflictingAction", () => {
  const shortcuts = {
    startRecording: "Command+Control+X",
    bringToFront: "Command+Control+O",
    captureScreenshot: "Command+Shift+1",
  };

  it("finds another action already bound to the accelerator", () => {
    // Rebinding bringToFront to startRecording's combo.
    expect(conflictingAction(shortcuts, "bringToFront", "Command+Control+X")).toBe(
      "startRecording",
    );
  });

  it("ignores the action's own current binding (re-picking the same combo is fine)", () => {
    expect(conflictingAction(shortcuts, "startRecording", "Command+Control+X")).toBeNull();
  });

  it("returns null when the accelerator is free", () => {
    expect(conflictingAction(shortcuts, "bringToFront", "Command+Control+K")).toBeNull();
  });
});
