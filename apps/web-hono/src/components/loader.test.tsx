import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { nonStyleXClassNames, styleXClassNames } from "@/test/stylex-classes";
import Loader from "./loader";

afterEach(cleanup);

describe("Loader", () => {
  it("styles its wrapper and spinner with StyleX, not Tailwind utilities", () => {
    const { container } = render(<Loader />);
    const wrapper = container.firstElementChild;
    expect(wrapper).not.toBeNull();
    expect(nonStyleXClassNames(wrapper as Element)).toEqual([]);
    const spinner = wrapper?.querySelector("svg");
    expect(spinner).not.toBeNull();
    // The spin comes from a StyleX class on the svg; without it the icon would sit still.
    expect(styleXClassNames(spinner as Element).length).toBeGreaterThan(0);
  });
});
