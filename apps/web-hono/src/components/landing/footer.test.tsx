import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";
import { renderWithProviders } from "@/test/render";
import { LEGAL_DOCUMENTS } from "@/components/legal/legal-config";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, className }: { to: string; children: unknown; className?: string }) => (
    <a href={to} className={className}>
      {children as never}
    </a>
  ),
}));
vi.mock("@kaipu/brand", () => ({ KaipuLogo: () => null }));

import { Footer } from "./footer";

afterEach(cleanup);

describe("Footer", () => {
  it("styles the footer and its links with StyleX, and keeps the page and legal links", () => {
    const { container } = renderWithProviders(<Footer />);
    expect(nonStyleXClassNames(container.querySelector("footer") as Element)).toEqual([]);
    const links = screen.getAllByRole("link");
    for (const link of links) {
      expect(nonStyleXClassNames(link)).toEqual([]);
    }
    const hrefs = links.map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(["/features", "/roadmap", ...Object.values(LEGAL_DOCUMENTS)]);
  });
});
