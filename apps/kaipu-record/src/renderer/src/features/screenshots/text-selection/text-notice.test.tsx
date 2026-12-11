import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TextNotice,
  TextShimmer,
  READING_NOTICE_DELAY_MS,
  UNAVAILABLE_NOTICE_MS,
} from "./text-notice";

describe("TextNotice", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const props = { enabled: true, loaded: true, wide: false } as const;

  it("shows 'reading' only after 300 ms pending, with the shimmer", () => {
    render(
      <>
        <TextNotice {...props} status="pending" />
        <TextShimmer enabled loaded status="pending" />
      </>,
    );
    expect(screen.queryByRole("status")).toBeNull();
    act(() => void vi.advanceTimersByTime(READING_NOTICE_DELAY_MS));
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "reading");
    expect(screen.getByTestId("text-shimmer")).toBeInTheDocument();
  });

  it("lays the shimmer over the box it is given, and over the whole stage without one", () => {
    const { rerender } = render(<TextShimmer enabled loaded status="pending" />);
    act(() => void vi.advanceTimersByTime(READING_NOTICE_DELAY_MS));
    expect(screen.getByTestId("text-shimmer").getAttribute("style")).toBeNull();
    rerender(
      <TextShimmer
        enabled
        loaded
        status="pending"
        style={{ inset: "auto", left: "10%", top: "20%", width: "50%", height: "40%" }}
      />,
    );
    const shimmer = screen.getByTestId("text-shimmer");
    expect(shimmer.style.left).toBe("10%");
    expect(shimmer.style.top).toBe("20%");
    expect(shimmer.style.width).toBe("50%");
    expect(shimmer.style.height).toBe("40%");
  });

  it("never flashes for a result that arrives within 300 ms", () => {
    const { rerender } = render(<TextNotice {...props} status="pending" />);
    act(() => void vi.advanceTimersByTime(READING_NOTICE_DELAY_MS - 1));
    rerender(<TextNotice {...props} status="ready" />);
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says unavailable, then goes away after 6 s", () => {
    render(<TextNotice {...props} status="unavailable" />);
    expect(screen.getByRole("status")).toHaveAttribute("data-state", "unavailable");
    act(() => void vi.advanceTimersByTime(UNAVAILABLE_NOTICE_MS));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows nothing with the flag off or the image not loaded", () => {
    const { rerender } = render(<TextNotice {...props} enabled={false} status="unavailable" />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<TextNotice {...props} loaded={false} status="unavailable" />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("marks the reading dot as an activity indicator, not the unavailable icon", () => {
    const { rerender } = render(<TextNotice {...props} status="pending" />);
    act(() => void vi.advanceTimersByTime(READING_NOTICE_DELAY_MS));
    expect(screen.getByRole("status").querySelector("[data-activity='pulse']")).not.toBeNull();
    rerender(<TextNotice {...props} status="unavailable" />);
    expect(screen.getByRole("status").querySelector("[data-activity]")).toBeNull();
  });

  it("animates the dot, and stops under prefers-reduced-motion", () => {
    // jsdom does not run CSS animations, so the stylesheet itself is the proof.
    const css = readFileSync(join(__dirname, "text-notice.module.css"), "utf-8");
    expect(css).toMatch(/\.dot\[data-activity="pulse"\]\s*\{[^}]*animation:\s*pulse/);
    expect(css).toMatch(/@keyframes pulse/);
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/\.dot\[data-activity="pulse"\]\s*\{[^}]*animation:\s*none/);
  });
});
