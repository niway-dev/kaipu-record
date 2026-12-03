import { afterEach, describe, expect, it } from "vitest";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import {
  forgetLibraryViews,
  recallLibraryView,
} from "@renderer/features/library/library-view-memory";
import { useRememberedScroll } from "./use-remembered-scroll";

function Page({ ready, scope = "ws-1" }: { ready: boolean; scope?: string }) {
  const anchor = useRef<HTMLDivElement>(null);
  useRememberedScroll(anchor, scope, ready);
  return (
    <main data-testid="main">
      <div ref={anchor} />
    </main>
  );
}

function scrollTo(main: HTMLElement, top: number): void {
  act(() => {
    main.scrollTop = top;
    main.dispatchEvent(new Event("scroll"));
  });
}

describe("useRememberedScroll", () => {
  afterEach(() => forgetLibraryViews());

  it("puts the list back where it was once it has rendered again", () => {
    const first = render(<Page ready />);
    scrollTo(first.getByTestId("main"), 640);
    first.unmount();

    const back = render(<Page ready={false} />);
    const main = back.getByTestId("main");
    expect(main.scrollTop).toBe(0);
    back.rerender(<Page ready />);
    expect(main.scrollTop).toBe(640);
  });

  it("does not record the clamp to 0 that happens while the list is still empty", () => {
    const first = render(<Page ready />);
    scrollTo(first.getByTestId("main"), 640);
    first.unmount();

    const back = render(<Page ready={false} />);
    scrollTo(back.getByTestId("main"), 0);
    expect(recallLibraryView("ws-1").scrollTop).toBe(640);
  });
});
