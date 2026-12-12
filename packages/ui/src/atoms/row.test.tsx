import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Row } from "./row";

describe("Row", () => {
  it("renders its label", () => {
    render(<Row label="Launch at login" />);
    expect(screen.getByText("Launch at login")).toBeInTheDocument();
  });

  it("renders the description and action only when given", () => {
    const { rerender } = render(<Row label="Theme" />);
    expect(screen.queryByText("Dark")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    rerender(<Row label="Theme" description="Dark" action={<button>Change</button>} />);
    expect(screen.getByText("Dark")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change" })).toBeInTheDocument();
  });

  it("hides the decorative icon from assistive tech", () => {
    render(<Row label="Cloud" icon={<svg data-testid="glyph" />} />);
    expect(screen.getByTestId("glyph").parentElement).toHaveAttribute("aria-hidden");
  });
});
