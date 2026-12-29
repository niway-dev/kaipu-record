import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRequestHeaders: vi.fn(),
  setResponseHeader: vi.fn(),
  apiFetch: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ handler: (fn: unknown) => fn }),
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequestHeaders: mocks.getRequestHeaders,
  setResponseHeader: mocks.setResponseHeader,
}));
vi.mock("../lib/backend.server", () => ({ apiFetch: mocks.apiFetch }));
vi.mock("../lib/proxy.server", () => ({ API_URL: "http://localhost:3000" }));

import { getOperatorSession, type OperatorSession } from "./session";

const callSession = () => (getOperatorSession as unknown as () => Promise<OperatorSession>)();

describe("getOperatorSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiFetch.mockResolvedValue(
      Response.json({ user: { name: "Owner", email: "owner@example.com" } }),
    );
  });

  it("forwards the cookie and cf-connecting-ip and returns the operator", async () => {
    mocks.getRequestHeaders.mockReturnValue(
      new Headers({ cookie: "better-auth.session_token=s1", "cf-connecting-ip": "203.0.113.7" }),
    );
    await expect(callSession()).resolves.toEqual({
      name: "Owner",
      email: "owner@example.com",
    });
    expect(mocks.setResponseHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(mocks.apiFetch).toHaveBeenCalledWith(
      "http://localhost:3000/api/auth/get-session?disableCookieCache=true",
      {
        headers: {
          cookie: "better-auth.session_token=s1",
          "cf-connecting-ip": "203.0.113.7",
        },
      },
    );
  });

  it("omits cf-connecting-ip when the request has none", async () => {
    mocks.getRequestHeaders.mockReturnValue(new Headers({ cookie: "session=s1" }));
    await callSession();
    expect(mocks.apiFetch.mock.calls[0]![1]).toEqual({ headers: { cookie: "session=s1" } });
  });

  it("returns null without calling the API when there is no cookie", async () => {
    mocks.getRequestHeaders.mockReturnValue(new Headers());
    await expect(callSession()).resolves.toBeNull();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});
