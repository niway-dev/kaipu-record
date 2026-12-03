import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";
import { renderWithProviders } from "@/test/render";
import { LEGAL_DOCUMENTS } from "./legal-config";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, className }: { to: string; children: unknown; className?: string }) => (
    <a href={to} className={className}>
      {children as never}
    </a>
  ),
}));

import { LegalLinks } from "./legal-links";

afterEach(cleanup);

describe("LegalLinks", () => {
  it("styles the nav and its links with StyleX and links to each legal document", () => {
    const { container } = renderWithProviders(<LegalLinks />);
    expect(nonStyleXClassNames(container.querySelector("nav") as Element)).toEqual([]);
    const links = screen.getAllByRole("link");
    for (const link of links) {
      expect(nonStyleXClassNames(link)).toEqual([]);
    }
    expect(links.map((link) => link.getAttribute("href"))).toEqual(Object.values(LEGAL_DOCUMENTS));
  });
});
