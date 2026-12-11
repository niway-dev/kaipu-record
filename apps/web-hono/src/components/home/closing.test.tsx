import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadUrls } from "@/lib/download";
import { renderWithProviders } from "@/test/render";

vi.mock("@kaipu/brand", () => ({ KaipuLogo: () => null }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/download-link", () => ({
  DownloadLink: ({
    children,
    href,
    placement,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { placement: string; href: string }) => (
    <a href={href} data-placement={placement} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("./pixel-grid", () => ({ PixelGrid: () => null }));

import { Closing } from "./closing";

afterEach(cleanup);

const href = (name: RegExp) => screen.getByRole("link", { name }).getAttribute("href");

describe("Closing", () => {
  it("offers every Linux format beside the Mac and Windows downloads", () => {
    renderWithProviders(<Closing />);
    expect(href(/Linux \(AppImage\)/)).toBe(downloadUrls.linuxAppImage);
    expect(href(/Ubuntu \/ Debian \(\.deb\)/)).toBe(downloadUrls.linuxDeb);
    expect(href(/Fedora \/ RHEL \(\.rpm\)/)).toBe(downloadUrls.linuxRpm);
    expect(href(/Windows \(beta\)/)).toBe(downloadUrls.windowsX64);
  });

  it("tells Linux visitors about chmod, the Ubuntu FUSE package and the native packages", () => {
    renderWithProviders(<Closing />);
    const note = screen.getByText(/chmod \+x/);
    expect(note.textContent).toContain("libfuse2t64");
    expect(note.textContent).toContain(".deb");
  });

  it("renders the Linux note in Spanish", () => {
    renderWithProviders(<Closing />, "es");
    expect(screen.getByText(/Dale permisos de ejecución/).textContent).toContain("libfuse2t64");
    expect(screen.getByText(/¿Prefieres un paquete nativo\?/)).toBeTruthy();
    expect(href(/Linux \(AppImage\)/)).toBe(downloadUrls.linuxAppImage);
  });
});
