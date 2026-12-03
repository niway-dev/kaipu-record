import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";

vi.mock("./landing-nav", () => ({ LandingNav: () => <nav data-testid="nav" /> }));
vi.mock("./footer", () => ({ Footer: () => <footer data-testid="footer" /> }));

import { PublicShell } from "./public-shell";

afterEach(cleanup);

describe("PublicShell", () => {
  it("styles its wrapper with StyleX and keeps the page between nav and footer", () => {
    const { container, getByText } = render(<PublicShell>page body</PublicShell>);
    const wrapper = container.firstElementChild as Element;
    expect(nonStyleXClassNames(wrapper)).toEqual([]);
    expect(getByText("page body")).toBeTruthy();
    expect(wrapper.querySelector("nav")).not.toBeNull();
    expect(wrapper.querySelector("footer")).not.toBeNull();
  });
});
