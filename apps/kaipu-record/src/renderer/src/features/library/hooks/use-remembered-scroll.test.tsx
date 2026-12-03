import { afterEach, describe, expect, it } from "vitest";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import {
  forgetLibraryViews,
  recallLibraryView,
  rememberLibraryView,
} from "@renderer/features/library/library-view-memory";
import { useLibraryFilters } from "./use-library-filters";
import { useRememberedScroll } from "./use-remembered-scroll";

function Page({
  ready,
  scope = "ws-1",
  view = "same",
}: {
  ready: boolean;
  scope?: string;
  view?: string;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  useRememberedScroll(anchor, scope, ready, view);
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

  it("drops the saved place when the view changes before the list could show it", () => {
    const first = render(<Page ready />);
    scrollTo(first.getByTestId("main"), 640);
    first.unmount();

    const back = render(<Page ready={false} view="filtered" />);
    const main = back.getByTestId("main");
    back.rerender(<Page ready view="cleared" />);
    expect(main.scrollTop).toBe(0);
  });

  it("restores the new workspace's place when the workspace changes under the page", () => {
    rememberLibraryView("ws-2", { searchTerm: "bravo", scrollTop: 300 });
    function Library({ scope }: { scope: string }) {
      const anchor = useRef<HTMLDivElement>(null);
      const { viewKey } = useLibraryFilters([], [], scope);
      useRememberedScroll(anchor, scope, true, viewKey);
      return (
        <main data-testid="main">
          <div ref={anchor} />
        </main>
      );
    }
    const page = render(<Library scope="ws-1" />);
    const main = page.getByTestId("main");
    page.rerender(<Library scope="ws-2" />);
    expect(main.scrollTop).toBe(300);
  });
});
