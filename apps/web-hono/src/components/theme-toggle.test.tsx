import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";
import { renderWithProviders } from "@/test/render";

const invalidate = vi.fn(async () => {});
const setLandingTheme = vi.fn(async (_arg: { data: string }) => {});
let landingTheme: "dark" | "light" = "dark";
vi.mock("@tanstack/react-router", () => ({
  useRouteContext: () => ({ landingTheme }),
  useRouter: () => ({ invalidate }),
}));
vi.mock("@/server-functions/set-landing-theme", () => ({
  setLandingTheme: (arg: { data: string }) => setLandingTheme(arg),
}));

import { ThemeToggle } from "./theme-toggle";

afterEach(() => {
  cleanup();
  landingTheme = "dark";
  vi.clearAllMocks();
});

describe("ThemeToggle", () => {
  it("styles the button with StyleX and sizes the icon to 16px", () => {
    const { container } = renderWithProviders(<ThemeToggle />);
    const button = screen.getByRole("button");
    expect(nonStyleXClassNames(button)).toEqual([]);
    expect(nonStyleXClassNames(container.querySelector("svg") as Element)).toEqual([]);
    expect(container.querySelector("svg")?.getAttribute("width")).toBe("16");
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("saves the opposite theme in the site cookie, then refreshes the route context", async () => {
    renderWithProviders(<ThemeToggle />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(setLandingTheme).toHaveBeenCalledWith({ data: "light" });
  });

  it("reads the theme from the route context", () => {
    landingTheme = "light";
    renderWithProviders(<ThemeToggle />);
    expect(screen.getByRole("button").getAttribute("aria-pressed")).toBe("true");
  });
});
