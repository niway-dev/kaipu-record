import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";

let landingTheme: "dark" | "light" = "dark";
vi.mock("@tanstack/react-router", () => ({ useRouteContext: () => ({ landingTheme }) }));
vi.mock("./landing-nav", () => ({ LandingNav: () => <nav data-testid="nav" /> }));
vi.mock("./footer", () => ({ Footer: () => <footer data-testid="footer" /> }));

import { PublicShell } from "./public-shell";

afterEach(() => {
  cleanup();
  landingTheme = "dark";
});

describe("PublicShell", () => {
  it("styles its wrapper with StyleX and keeps the page between nav and footer", () => {
    const { container, getByText } = render(<PublicShell>page body</PublicShell>);
    const wrapper = container.firstElementChild as Element;
    expect(nonStyleXClassNames(wrapper)).toEqual([]);
    expect(getByText("page body")).toBeTruthy();
    expect(wrapper.querySelector("nav")).not.toBeNull();
    expect(wrapper.querySelector("footer")).not.toBeNull();
  });

  it("takes data-theme from the site's theme cookie, as the server read it", () => {
    landingTheme = "light";
    const light = render(<PublicShell>x</PublicShell>);
    expect(light.container.firstElementChild?.getAttribute("data-theme")).toBe("light");
    cleanup();
    landingTheme = "dark";
    const dark = render(<PublicShell>x</PublicShell>);
    expect(dark.container.firstElementChild?.hasAttribute("data-theme")).toBe(false);
  });
});
