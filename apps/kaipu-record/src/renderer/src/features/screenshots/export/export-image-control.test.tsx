import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ExportImageControl } from "./export-image-control";
import { settingsForPreset, withChange, type ImageExportSettings } from "./image-export-settings";

function renderControl(
  overrides: Partial<Parameters<typeof ExportImageControl>[0]> = {},
): ReturnType<typeof vi.fn> {
  const onSettingsChange = vi.fn();
  render(
    <ExportImageControl
      settings={settingsForPreset("recommended")}
      onSettingsChange={onSettingsChange}
      neededScale={1}
      neededLimited={false}
      frame={{ w: 1000, h: 500 }}
      bg="dark"
      frameRadius={0}
      open
      onOpenChange={vi.fn()}
      disabled={false}
      exportedName={null}
      measure={() => new Promise<number>(() => {})}
      onExport={vi.fn()}
      sceneRevision={{}}
      {...overrides}
    />,
  );
  return onSettingsChange;
}

describe("ExportImageControl rows", () => {
  it("offers purpose-named rows, Recommended selected by default", () => {
    renderControl();
    for (const name of ["Recommended", "Maximum quality", "For web", "Light"]) {
      expect(screen.getByRole("radio", { name })).toBeTruthy();
    }
    expect(screen.getByRole("radio", { name: "Recommended" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.queryByRole("radio", { name: "Custom" })).toBeNull();
  });

  it("shows no chips on Maximum quality when it plans the same 1× PNG as Recommended", () => {
    renderControl({ neededScale: 1 });
    expect(screen.queryByText("No detail lost")).toBeNull();
    expect(screen.queryByText("Heavy file")).toBeNull();
  });

  it("keeps only the ⚠ chip on Maximum quality when the needed scale was capped", () => {
    renderControl({ neededScale: 4, neededLimited: true });
    expect(screen.queryByText("No detail lost")).toBeNull();
    expect(screen.getByText("Heavy file")).toBeTruthy();
  });

  it("marks Maximum quality with a ✓ and a ⚠ chip", () => {
    renderControl({ neededScale: 2 });
    expect(screen.getByText("No detail lost")).toBeTruthy();
    expect(screen.getByText("Heavy file")).toBeTruthy();
  });

  it("picks a row's settings on click", () => {
    const onChange = renderControl();
    fireEvent.click(screen.getByRole("radio", { name: "Maximum quality" }));
    expect(onChange).toHaveBeenLastCalledWith(settingsForPreset("maximum"));
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(onChange).toHaveBeenLastCalledWith(settingsForPreset("small"));
  });

  it("selects the Maximum quality row from settings and shows the needed size", () => {
    renderControl({ settings: settingsForPreset("maximum"), neededScale: 2 });
    expect(
      screen.getByRole("radio", { name: "Maximum quality" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByText("2000 × 1000 px")).toBeTruthy();
  });

  it("shows a Custom row once the settings are edited by hand", () => {
    const custom: ImageExportSettings = withChange(settingsForPreset("web"), { scale: 2 });
    renderControl({ settings: custom });
    expect(screen.getByRole("radio", { name: "Custom" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("ExportImageControl advanced", () => {
  it("keeps Format, Quality and Scale behind a collapsed Advanced section", () => {
    renderControl();
    const toggle = screen.getByRole("button", { name: "Advanced" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Format")).toBeNull();
    expect(screen.queryByRole("radio", { name: /Original size/ })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Format")).toBeTruthy();
    expect(screen.getByText("Quality")).toBeTruthy();
  });

  it("labels each scale in plain words and keeps the × value", () => {
    const onChange = renderControl();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByRole("radio", { name: /Half size/ }).textContent).toContain("0.5×");
    expect(screen.getByRole("radio", { name: /Original size/ }).textContent).toContain("1×");
    const double = screen.getByRole("radio", { name: /Double resolution \(Retina\)/ });
    expect(double.textContent).toContain("2×");
    fireEvent.click(double);
    expect(onChange).toHaveBeenLastCalledWith(
      withChange(settingsForPreset("recommended"), { scale: 2 }),
    );
  });
});

describe("ExportImageControl detail hint", () => {
  const hint = /Some images lose detail at this size/;

  it("is not shown when no image needs more than 1x", () => {
    renderControl({ neededScale: 1 });
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("is shown on another row when an image needs more, and picks Maximum quality", () => {
    const onChange = renderControl({ neededScale: 2 });
    fireEvent.click(screen.getByText(hint));
    expect(onChange).toHaveBeenLastCalledWith(settingsForPreset("maximum"));
  });

  it("is not shown on the Maximum quality row", () => {
    renderControl({ neededScale: 3, settings: settingsForPreset("maximum") });
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("is not shown when Maximum is edited to WebP and keeps the max scale", () => {
    const edited = withChange(settingsForPreset("maximum"), { format: "webp" });
    renderControl({ neededScale: 3, settings: edited });
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("is not shown for a Custom 2x when 2 is needed", () => {
    renderControl({
      neededScale: 2,
      settings: withChange(settingsForPreset("recommended"), { scale: 2 }),
    });
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("says the images are too small when capped, not clickable on Maximum", () => {
    const onChange = renderControl({
      neededScale: 4,
      neededLimited: true,
      settings: settingsForPreset("maximum"),
    });
    const text = screen.getByText(/too small on the canvas to keep all their detail/);
    expect(text.closest("button")).toBeNull();
    fireEvent.click(text);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByText("No detail lost")).toBeNull();
  });

  const limitedText = /too small on the canvas to keep all their detail/;

  it("shows the limited message but not as an action when Maximum would not be sharper", () => {
    // Needed 1 (huge frame clamped): Maximum is the same 1x PNG as Recommended.
    const onChange = renderControl({ neededScale: 1, neededLimited: true });
    expect(screen.queryByText(hint)).toBeNull();
    const text = screen.getByText(limitedText);
    expect(text.closest("button")).toBeNull();
    fireEvent.click(text);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("is not an action on a Custom row already at the max scale", () => {
    const onChange = renderControl({
      neededScale: 4,
      neededLimited: true,
      settings: withChange(settingsForPreset("maximum"), { format: "webp" }),
    });
    const text = screen.getByText(limitedText);
    expect(text.closest("button")).toBeNull();
    fireEvent.click(text);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("is an action on Light when 2 is needed", () => {
    const onChange = renderControl({ neededScale: 2, settings: settingsForPreset("small") });
    fireEvent.click(screen.getByText(hint));
    expect(onChange).toHaveBeenLastCalledWith(settingsForPreset("maximum"));
  });

  it("keeps the capped message clickable off Maximum when Maximum is sharper", () => {
    const onChange = renderControl({ neededScale: 4, neededLimited: true });
    fireEvent.click(screen.getByText(limitedText));
    expect(onChange).toHaveBeenLastCalledWith(settingsForPreset("maximum"));
  });

  it("checks the Highest detail scale option when scale is max", () => {
    renderControl({
      neededScale: 3,
      settings: withChange(settingsForPreset("maximum"), { format: "webp" }),
    });
    const keep = screen.getByRole("radio", { name: /Highest detail/ });
    expect(keep.getAttribute("aria-checked")).toBe("true");
    expect(keep.textContent).toContain("3×");
  });

  it("sets aria-controls on Advanced only while it is open", () => {
    renderControl();
    const toggle = screen.getByRole("button", { name: "Advanced" });
    expect(toggle.getAttribute("aria-controls")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-controls")).toBe("export-advanced-body");
  });
});

describe("ExportImageControl JPEG notice", () => {
  const jpeg = withChange(settingsForPreset("recommended"), { format: "jpeg" });

  it("warns that transparent corners become white when the frame is rounded over a background", () => {
    renderControl({ settings: jpeg, frameRadius: 12 });
    expect(screen.getByText("Transparent areas become white in JPEG.")).toBeTruthy();
  });

  it("stays quiet for a JPEG with a square frame over a background", () => {
    renderControl({ settings: jpeg, frameRadius: 0 });
    expect(screen.queryByText("Transparent areas become white in JPEG.")).toBeNull();
  });
});
