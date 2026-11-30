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
      frame={{ w: 1000, h: 500 }}
      bg="dark"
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

  it("marks Maximum quality with a ✓ and a ⚠ chip", () => {
    renderControl();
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
});
