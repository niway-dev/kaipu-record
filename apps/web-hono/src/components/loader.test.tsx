import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";
import Loader from "./loader";

afterEach(cleanup);

describe("Loader", () => {
  it("styles its wrapper and spinner with StyleX, not Tailwind utilities", () => {
    const { container } = render(<Loader />);
    const wrapper = container.firstElementChild;
    expect(wrapper).not.toBeNull();
    expect(nonStyleXClassNames(wrapper as Element)).toEqual([]);
    expect(wrapper?.querySelector("svg")).not.toBeNull();
  });
});
