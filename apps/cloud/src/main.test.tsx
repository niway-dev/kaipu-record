/** The entry point: it mounts the app, except inside a frame. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isFramed: vi.fn<() => boolean>(),
  createRoot: vi.fn(() => ({ render: vi.fn() })),
}));

vi.mock("@/lib/framed", () => ({ isFramed: mocks.isFramed }));
vi.mock("react-dom/client", () => ({ createRoot: mocks.createRoot }));
vi.mock("@/app", () => ({ App: () => null }));
vi.mock("@/router", () => ({ createAppRouter: vi.fn() }));
vi.mock("@/lib/discovery", () => ({ readDiscovery: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  mocks.createRoot.mockClear();
  document.body.innerHTML = '<div id="root"></div>';
});

describe("main", () => {
  it("mounts the app", async () => {
    mocks.isFramed.mockReturnValue(false);
    await import("./main");
    expect(mocks.createRoot).toHaveBeenCalledOnce();
  });

  it("mounts nothing inside a frame", async () => {
    mocks.isFramed.mockReturnValue(true);
    await import("./main");
    expect(mocks.createRoot).not.toHaveBeenCalled();
  });
});
