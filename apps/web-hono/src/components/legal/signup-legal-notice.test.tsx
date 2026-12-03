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

import { SignupLegalNotice } from "./signup-legal-notice";

afterEach(cleanup);

describe("SignupLegalNotice", () => {
  it.each(["app", "inherit"] as const)("styles text and links with StyleX (%s tone)", (tone) => {
    const { container } = renderWithProviders(<SignupLegalNotice tone={tone} />);
    const paragraph = container.querySelector("p");
    expect(paragraph).not.toBeNull();
    expect(nonStyleXClassNames(paragraph as Element)).toEqual([]);
    for (const link of screen.getAllByRole("link")) {
      expect(nonStyleXClassNames(link)).toEqual([]);
    }
  });

  it("keeps the terms, cloud terms and privacy links of the sign-up notice", () => {
    renderWithProviders(<SignupLegalNotice tone="app" />);
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual([LEGAL_DOCUMENTS.terms, LEGAL_DOCUMENTS.cloud, LEGAL_DOCUMENTS.privacy]);
  });
});
