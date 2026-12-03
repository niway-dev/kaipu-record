import { act, cleanup, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";
import { AppToaster } from "./app-toaster";

// jsdom has no matchMedia; Sonner reads the colour scheme through it.
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});

/** The icon drawn inside the toast that shows `title`. */
async function iconOf(title: string): Promise<Element> {
  const toastElement = (await screen.findByText(title)).closest("[data-sonner-toast]");
  const icon = toastElement?.querySelector("svg");
  expect(icon).not.toBeNull();
  return icon as Element;
}

describe("AppToaster icons", () => {
  it("draws the loading spinner at 16px with a StyleX class, not Tailwind", async () => {
    render(<AppToaster />);
    act(() => {
      toast.loading("Saving");
    });
    const icon = await iconOf("Saving");
    expect(icon.getAttribute("width")).toBe("16");
    expect(icon.getAttribute("height")).toBe("16");
    expect(nonStyleXClassNames(icon)).toEqual([]);
  });

  it("keeps 16px icons when a loading toast resolves to success", async () => {
    render(<AppToaster />);
    let id: string | number = "";
    act(() => {
      id = toast.loading("Uploading");
    });
    await iconOf("Uploading");
    act(() => {
      toast.success("Uploaded", { id });
    });
    const icon = await iconOf("Uploaded");
    expect(icon.getAttribute("width")).toBe("16");
    expect(nonStyleXClassNames(icon)).toEqual([]);
  });
});
