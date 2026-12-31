import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EditorToolbar,
  EditorToolRail,
  groupClickAction,
  HOLD_OPEN_MS,
  nextToolInGroup,
  type EditorToolbarProps,
  type EditorToolRailProps,
} from "./editor-toolbar";

function renderToolbar(overrides: Partial<EditorToolbarProps> = {}): EditorToolbarProps {
  const props: EditorToolbarProps = {
    canUndo: true,
    canRedo: true,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onCaptureFrame: vi.fn(),
    captureDisabled: false,
    onExport: vi.fn(),
    exportDisabled: false,
    ...overrides,
  };
  render(<EditorToolbar {...props} />);
  return props;
}

/** The drawing and camera tools now live in the vertical rail beside the preview. */
function renderRail(overrides: Partial<EditorToolRailProps> = {}): EditorToolRailProps {
  const props: EditorToolRailProps = {
    tool: "select",
    onToolChange: vi.fn(),
    onAddZoom: vi.fn(),
    privacyDisabled: false,
    onAddMute: vi.fn(),
    onToggleMuteAll: vi.fn(),
    audioMuted: false,
    ...overrides,
  };
  const view = render(<EditorToolRail {...props} />);
  rerenderRail = (next) => view.rerender(<EditorToolRail {...props} {...next} />);
  return props;
}
let rerenderRail: (next: Partial<EditorToolRailProps>) => void = () => {};

describe("EditorToolbar", () => {
  it("a second click on the active Annotate opens the flyout and does not change the tool", () => {
    const props = renderRail({ tool: "box" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Box" }));
    expect(screen.getByRole("menu", { name: "Annotate" })).toBeInTheDocument();
    expect(props.onToolChange).not.toHaveBeenCalled();
  });

  it("a first click on an inactive group arms its variant and opens no flyout", () => {
    const props = renderRail({ tool: "select" });
    fireEvent.click(screen.getByRole("button", { name: "Box" }));
    expect(props.onToolChange).toHaveBeenCalledWith("box");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("remembers the last variant: back on Select, Annotate still shows Text and re-arms it", () => {
    const props = renderRail({ tool: "text" });
    rerenderRail({ tool: "select" });
    const annotate = screen.getByRole("button", { name: "Text" });
    expect(annotate.className).not.toMatch(/toolActive/);
    fireEvent.click(annotate);
    expect(props.onToolChange).toHaveBeenLastCalledWith("text");
  });
});

describe("EditorToolRail — v2 camera group", () => {
  it("the Zoom button fires onAddZoom", () => {
    const props = renderRail();
    fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
    expect(props.onAddZoom).toHaveBeenCalledTimes(1);
  });
});

describe("EditorToolbar — v2 tooltip shortcuts (PR 10 polish)", () => {
  it("appends the shortcut to every button with one, without changing its accessible name", () => {
    // The convention spans both pieces of the chrome since the tools moved into
    // the rail; rendering one would silently stop covering half the buttons.
    renderRail();
    renderToolbar();
    expect(screen.getByRole("button", { name: "Select" })).toHaveAttribute("title", "Select (V)");
    // A group with variants names the next one after the shortcut.
    expect(screen.getByRole("button", { name: "Box" })).toHaveAttribute(
      "title",
      "Box (R) · Hold or right-click for more",
    );
    expect(screen.getByRole("button", { name: "Zoom" }).getAttribute("title")).toMatch(/\(Z\)$/);
    expect(screen.getByRole("button", { name: "Blur" })).toHaveAttribute(
      "title",
      "Blur (B) · Hold or right-click for more",
    );
    expect(screen.getByRole("button", { name: "Undo" })).toHaveAttribute("title", "Undo (⌘Z)");
    expect(screen.getByRole("button", { name: "Redo" })).toHaveAttribute("title", "Redo (⇧⌘Z)");
  });

  it("prints Windows key names, never macOS glyphs, when the bridge reports win32", () => {
    const api = window.electronAPI as { platform: string };
    const original = api.platform;
    api.platform = "win32";
    try {
      renderToolbar();
      expect(screen.getByRole("button", { name: "Undo" })).toHaveAttribute(
        "title",
        "Undo (Ctrl+Z)",
      );
      expect(screen.getByRole("button", { name: "Redo" })).toHaveAttribute(
        "title",
        "Redo (Ctrl+Shift+Z)",
      );
    } finally {
      api.platform = original;
    }
  });
});

describe("EditorToolRail — v2 privacy tools", () => {
  it("arms Blur first; a second click opens a flyout where Cover is one pick away", () => {
    const props = renderRail();
    fireEvent.click(screen.getByRole("button", { name: "Blur" }));
    expect(props.onToolChange).toHaveBeenLastCalledWith("blur");
    rerenderRail({ tool: "blur" });
    fireEvent.click(screen.getByRole("button", { name: "Blur" }));
    const menu = screen.getByRole("menu", { name: "Privacy" });
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Cover/ }));
    expect(props.onToolChange).toHaveBeenLastCalledWith("cover");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("follows the keyboard: C from anywhere shows Cover on the Privacy button", () => {
    renderRail();
    rerenderRail({ tool: "cover" });
    const privacy = screen.getByRole("button", { name: "Cover" });
    expect(privacy).toHaveAttribute("data-tool-group", "privacy");
    expect(privacy.className).toMatch(/toolActive/);
  });
});

describe("EditorToolRail — audio", () => {
  // Mute-a-section and mute-everything are both actions: neither is a mode that stays
  // armed, so the Audio button always opens the flyout and the pick runs the action.
  it("opens a flyout with both actions; Mute a section adds a muted section", () => {
    const props = renderRail();
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    const menu = screen.getByRole("menu", { name: "Audio" });
    expect(menu.querySelectorAll('[role^="menuitem"]')).toHaveLength(2);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Mute a section/ }));
    expect(props.onAddMute).toHaveBeenCalledOnce();
    expect(props.onToggleMuteAll).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("reads pressed, and its flyout offers Unmute, when the recording is already muted", () => {
    const props = renderRail({ audioMuted: true });
    const audio = screen.getByRole("button", { name: "Audio" });
    // The muted state is carried by the checkbox item, not by a toggle on the opener.
    expect(audio).not.toHaveAttribute("aria-pressed");
    expect(audio).toHaveAttribute("data-pressed", "true");
    fireEvent.click(audio);
    const unmute = screen.getByRole("menuitemcheckbox", { name: /Unmute the recording/ });
    expect(unmute).toHaveAttribute("aria-checked", "true");
    fireEvent.click(unmute);
    expect(props.onToggleMuteAll).toHaveBeenCalledOnce();
  });
});

describe("EditorToolRail — flyout", () => {
  function openAnnotate(): { button: HTMLElement; menu: HTMLElement; props: EditorToolRailProps } {
    const props = renderRail({ tool: "arrow" });
    const button = screen.getByRole("button", { name: "Arrow" });
    button.focus();
    fireEvent.click(button);
    return { button, menu: screen.getByRole("menu", { name: "Annotate" }), props };
  }

  it("lists every variant with its label and shortcut, the current one marked", () => {
    const { menu } = openAnnotate();
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["BoxR", "ArrowA", "TextT"]);
    expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(items[1]!.className).toMatch(/flyoutCurrent/);
  });

  it("picking a variant arms it, closes the flyout and returns focus to the button", () => {
    const { button, menu, props } = openAnnotate();
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Text/ }));
    expect(props.onToolChange).toHaveBeenLastCalledWith("text");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("closes on Escape without changing the tool, and focus returns to the button", () => {
    const { button, props } = openAnnotate();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(props.onToolChange).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
  });

  it("closes on a click outside", () => {
    openAnnotate();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens with the current variant focused; arrows move between options and wrap", () => {
    const { menu } = openAnnotate();
    const [box, arrow, text] = within(menu).getAllByRole("menuitemradio");
    expect(arrow).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(text).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(box).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(text).toHaveFocus();
  });

  it("Enter on the focused option picks it", async () => {
    const { props } = openAnnotate();
    const user = userEvent.setup();
    await user.keyboard("{ArrowUp}{Enter}");
    expect(props.onToolChange).toHaveBeenLastCalledWith("box");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Space activates the focused option, like Enter", () => {
    const { menu, props } = openAnnotate();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: " " });
    expect(props.onToolChange).toHaveBeenLastCalledWith("text");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps navigation and shortcut letters from reaching the window's handler", () => {
    openAnnotate();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    try {
      for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "r", "b", "z", "v"]) {
        fireEvent.keyDown(document.activeElement!, { key });
      }
      expect(screen.getByRole("menu")).toBeInTheDocument();
      expect(seen).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", seen);
    }
  });

  it("Escape does not reach the window either", () => {
    openAnnotate();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    window.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
  });

  it("Tab closes the flyout and lets focus move on: no preventDefault, no refocus", () => {
    const { button } = openAnnotate();
    const notPrevented = fireEvent.keyDown(screen.getByRole("menu"), { key: "Tab" });
    expect(notPrevented).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(button).not.toHaveFocus();
  });

  it("closes when the window is resized", () => {
    openAnnotate();
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes when anything scrolls", () => {
    openAnnotate();
    fireEvent.scroll(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes when its button becomes disabled (Privacy over a slide)", () => {
    renderRail({ tool: "blur" });
    fireEvent.click(screen.getByRole("button", { name: "Blur" }));
    expect(screen.getByRole("menu", { name: "Privacy" })).toBeInTheDocument();
    rerenderRail({ tool: "blur", privacyDisabled: true });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("clicking the button again closes the flyout", () => {
    const { button } = openAnnotate();
    fireEvent.click(button);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("groupClickAction", () => {
  it("arms the remembered variant when the group is not active", () => {
    expect(groupClickAction("annotate", "select", "arrow")).toEqual({ kind: "arm", tool: "arrow" });
    expect(groupClickAction("privacy", "box", "cover")).toEqual({ kind: "arm", tool: "cover" });
  });

  it("opens the flyout when the group is already active", () => {
    expect(groupClickAction("annotate", "box", "box")).toEqual({ kind: "open" });
    expect(groupClickAction("privacy", "cover", "cover")).toEqual({ kind: "open" });
  });
});

describe("EditorToolRail — recorded cursor", () => {
  it("opens the cursor settings, and Select stops reading as active while they are open", () => {
    const onOpenCursor = vi.fn();
    renderRail({ tool: "select", onOpenCursor, cursorSelected: true });
    const cursor = screen.getByRole("button", { name: "Cursor" });
    expect(cursor).toHaveAttribute("aria-pressed", "true");
    expect(cursor.className).toMatch(/toolActive/);
    expect(screen.getByRole("button", { name: "Select" }).className).not.toMatch(/toolActive/);
    fireEvent.click(cursor);
    expect(onOpenCursor).toHaveBeenCalledOnce();
  });
});

describe("EditorToolRail — press and hold, right-click (Photoshop convention)", () => {
  afterEach(() => vi.useRealTimers());

  it("holding an inactive group opens its flyout without arming it, and the release does not click", () => {
    vi.useFakeTimers();
    const props = renderRail({ tool: "select" });
    const button = screen.getByRole("button", { name: "Box" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    expect(screen.queryByRole("menu")).toBeNull();
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS));
    expect(screen.getByRole("menu", { name: "Annotate" })).toBeInTheDocument();
    fireEvent.pointerUp(button);
    fireEvent.click(button);
    expect(props.onToolChange).not.toHaveBeenCalled();
    // The release did not toggle it shut either.
    expect(screen.getByRole("menu", { name: "Annotate" })).toBeInTheDocument();
  });

  it("holding the active group opens the flyout once and the release does not close it", () => {
    vi.useFakeTimers();
    renderRail({ tool: "box" });
    const button = screen.getByRole("button", { name: "Box" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS));
    fireEvent.pointerUp(button);
    fireEvent.click(button);
    expect(screen.getByRole("menu", { name: "Annotate" })).toBeInTheDocument();
  });

  it("a release before the threshold is a normal click: it arms and opens nothing", () => {
    vi.useFakeTimers();
    const props = renderRail({ tool: "select" });
    const button = screen.getByRole("button", { name: "Box" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS - 50));
    fireEvent.pointerUp(button);
    fireEvent.click(button);
    act(() => void vi.advanceTimersByTime(1000));
    expect(props.onToolChange).toHaveBeenCalledOnce();
    expect(props.onToolChange).toHaveBeenCalledWith("box");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("a click after an abandoned hold (pointer left, no click) is not swallowed", () => {
    vi.useFakeTimers();
    const props = renderRail({ tool: "select" });
    const button = screen.getByRole("button", { name: "Blur" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS));
    fireEvent.pointerLeave(button);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    fireEvent.pointerUp(button);
    fireEvent.click(button);
    expect(props.onToolChange).toHaveBeenCalledWith("blur");
  });

  it("an abandoned hold (pointercancel) does not swallow the next keyboard activation", () => {
    vi.useFakeTimers();
    const props = renderRail({ tool: "select" });
    const button = screen.getByRole("button", { name: "Box" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS));
    fireEvent.pointerCancel(button);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    // Enter and Space send no pointerdown: keydown, then the click.
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button);
    expect(props.onToolChange).toHaveBeenCalledWith("box");
  });

  it("a keyboard activation right after a completed hold is not swallowed either", () => {
    vi.useFakeTimers();
    const props = renderRail({ tool: "select" });
    const button = screen.getByRole("button", { name: "Box" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS));
    // No release click arrives (the pointer was released elsewhere); then Enter.
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button);
    expect(props.onToolChange).toHaveBeenCalledWith("box");
  });

  it("a touch held for 400 ms does not open the flyout, a pen does", () => {
    vi.useFakeTimers();
    renderRail({ tool: "select" });
    const button = screen.getByRole("button", { name: "Box" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(400));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.pointerUp(button);
    fireEvent.pointerDown(button, { button: 0, pointerType: "pen" });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS));
    expect(screen.getByRole("menu", { name: "Annotate" })).toBeInTheDocument();
  });

  it("a hold on Audio opens its flyout and stays open after the release", () => {
    vi.useFakeTimers();
    renderRail();
    const button = screen.getByRole("button", { name: "Audio" });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS));
    fireEvent.click(button);
    expect(screen.getByRole("menu", { name: "Audio" })).toBeInTheDocument();
  });

  it("only the primary button holds: a right-button press arms no timer", () => {
    vi.useFakeTimers();
    renderRail({ tool: "select" });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Box" }), { button: 2 });
    act(() => void vi.advanceTimersByTime(HOLD_OPEN_MS * 2));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("right-click opens the flyout and suppresses the native context menu", () => {
    const props = renderRail({ tool: "select" });
    const button = screen.getByRole("button", { name: "Blur" });
    const notPrevented = fireEvent.contextMenu(button);
    expect(notPrevented).toBe(false);
    expect(screen.getByRole("menu", { name: "Privacy" })).toBeInTheDocument();
    expect(props.onToolChange).not.toHaveBeenCalled();
  });

  it("right-click opens Audio's flyout too", () => {
    renderRail();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Audio" }));
    expect(screen.getByRole("menu", { name: "Audio" })).toBeInTheDocument();
  });
});

describe("nextToolInGroup", () => {
  it("cycles forward through the group and wraps", () => {
    expect(nextToolInGroup("box")).toBe("arrow");
    expect(nextToolInGroup("arrow")).toBe("text");
    expect(nextToolInGroup("text")).toBe("box");
    expect(nextToolInGroup("blur")).toBe("cover");
    expect(nextToolInGroup("cover")).toBe("blur");
  });

  it("has no group for Select", () => {
    expect(nextToolInGroup("select")).toBeNull();
  });
});

describe("EditorToolRail — Captures (NIW2-764)", () => {
  it("marks Captures pressed while open, and Select as not active then", () => {
    renderRail({ onToggleCaptures: vi.fn(), capturesOpen: true, tool: "select" });
    expect(screen.getByRole("button", { name: "Captures" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Select" }).className).not.toMatch(/toolActive/);
  });

  it("disables Hide camera from here with the reason as its tooltip", () => {
    const onHideWebcam = vi.fn();
    const reasons = {
      "in-part": "Inside a part the camera cannot be hidden. Pick a spot outside it.",
      "in-hidden": "The camera is already hidden here.",
      "no-room": "Not enough room here: under 1 second is left before the next block or the end.",
      "on-slide": "A slide has no camera to hide.",
    } as const;
    for (const [block, reason] of Object.entries(reasons)) {
      cleanup();
      renderRail({ onHideWebcam, hideWebcamBlock: block as keyof typeof reasons });
      const hide = screen.getByRole("button", { name: "Hide camera from here" });
      expect(hide).toBeDisabled();
      expect(hide).toHaveAttribute("title", reason);
      fireEvent.click(hide);
    }
    expect(onHideWebcam).not.toHaveBeenCalled();
  });

  it("enables it again when nothing blocks the playhead", () => {
    const onHideWebcam = vi.fn();
    renderRail({ onHideWebcam, hideWebcamBlock: "in-part" });
    expect(screen.getByRole("button", { name: "Hide camera from here" })).toBeDisabled();
    rerenderRail({ hideWebcamBlock: null });
    const hide = screen.getByRole("button", { name: "Hide camera from here" });
    expect(hide).toBeEnabled();
    fireEvent.click(hide);
    expect(onHideWebcam).toHaveBeenCalledOnce();
  });
});

describe("EditorToolRail — Transcript (NIW2-818)", () => {
  it("has no Transcript button without the handler (the flag is off)", () => {
    renderRail({ onToggleCaptures: vi.fn() });
    expect(screen.queryByRole("button", { name: "Transcript" })).toBeNull();
  });
});
