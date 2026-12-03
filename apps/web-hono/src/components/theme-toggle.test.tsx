import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";
import { renderWithProviders } from "@/test/render";

import { ThemeToggle } from "./theme-toggle";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("ThemeToggle", () => {
  it("styles the button with StyleX, sizes the icon to 16px, and switches to light", () => {
    const { container } = renderWithProviders(<ThemeToggle />);
    const button = screen.getByRole("button");
    expect(nonStyleXClassNames(button)).toEqual([]);
    expect(nonStyleXClassNames(container.querySelector("svg") as Element)).toEqual([]);
    expect(container.querySelector("svg")?.getAttribute("width")).toBe("16");
    expect(button.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem("kaipu-theme")).toBe("light");
  });
});
