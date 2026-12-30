import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CaptureResult } from "posthog-js";
import { scrubEventBeforeSend } from "@renderer/features/analytics/analytics-client";
import { ServerSettings } from "./server-settings";

const report = (message: string): string =>
  JSON.stringify(
    scrubEventBeforeSend({
      uuid: "u",
      event: "$exception",
      properties: { message },
    } as CaptureResult),
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ServerSettings and analytics", () => {
  it("hides a listed server, web address included, from every later report", async () => {
    vi.spyOn(window.electronAPI.servers, "list").mockResolvedValue([
      {
        origin: "https://archive.example.org",
        name: "Archive Room",
        kind: "custom",
        webUrl: "https://web.archive-room.example",
        active: false,
        queuedUploads: 0,
      },
    ]);
    render(<ServerSettings />);
    await screen.findByText("Archive Room");

    expect(
      report("Archive Room: https://archive.example.org and web.archive-room.example"),
    ).not.toMatch(/archive/i);
  });

  it("hides an address being checked, and where it redirects, even when the check fails", async () => {
    const check = vi.spyOn(window.electronAPI.servers, "check").mockResolvedValue({
      ok: false,
      reason: "redirected",
      redirectOrigin: "https://moved.example.net",
    });
    render(<ServerSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Add a server" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "lab.example.io" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    expect(check).toHaveBeenCalledWith("lab.example.io");
    expect(report("https://lab.example.io moved to https://moved.example.net")).not.toMatch(
      /lab\.example|moved\.example/,
    );
  });
});
