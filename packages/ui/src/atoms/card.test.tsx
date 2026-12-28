import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Card } from "./card";

describe("Card", () => {
  it("renders its children", () => {
    render(
      <Card>
        <p>Storage</p>
      </Card>,
    );
    expect(screen.getByText("Storage")).toBeInTheDocument();
  });
});
