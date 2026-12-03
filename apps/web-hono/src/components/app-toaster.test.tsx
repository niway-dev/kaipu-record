import { act, cleanup, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames, styleXClassNames } from "@/test/stylex-classes";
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
    render(<AppToaster theme="dark" />);
    act(() => {
      toast.loading("Saving");
    });
    const icon = await iconOf("Saving");
    expect(icon.getAttribute("width")).toBe("16");
    expect(icon.getAttribute("height")).toBe("16");
    // The spin comes from a StyleX class on the svg; without it the icon would sit still.
    expect(styleXClassNames(icon).length).toBeGreaterThan(0);
    expect(nonStyleXClassNames(icon)).toEqual([]);
  });

  it("keeps 16px icons when a loading toast resolves to success", async () => {
    render(<AppToaster theme="dark" />);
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

describe("AppToaster colors", () => {
  /** The `<ol>` Sonner styles, once a toast is showing. */
  async function hostOf(theme: "dark" | "light"): Promise<HTMLElement> {
    render(<AppToaster theme={theme} />);
    act(() => {
      toast("Hello");
    });
    const host = (await screen.findByText("Hello")).closest("[data-sonner-toaster]");
    expect(host).not.toBeNull();
    return host as HTMLElement;
  }

  it("reads the kaipu tokens, never the shadcn variables", async () => {
    const host = await hostOf("dark");
    expect(host.style.getPropertyValue("--normal-bg")).toBe("var(--kaipu-bg-modal)");
    expect(host.style.getPropertyValue("--normal-text")).toBe("var(--kaipu-text-primary)");
    expect(host.style.getPropertyValue("--normal-border")).toBe("var(--kaipu-border)");
    expect(host.style.getPropertyValue("--border-radius")).toBe("0.625rem");
  });

  it("takes the light token values from a data-theme ancestor, as the legal pages do", async () => {
    const light = await hostOf("light");
    expect(light.closest('[data-theme="light"]')).not.toBeNull();
    cleanup();
    const dark = await hostOf("dark");
    expect(dark.closest("[data-theme]")).toBeNull();
  });
});
