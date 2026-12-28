import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nonStyleXClassNames } from "@/test/stylex-classes";
import { renderWithProviders } from "@/test/render";

const setLocale = vi.hoisted(() => vi.fn());

vi.mock("@kaipu/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@kaipu/i18n")>()),
  useSetLocale: () => setLocale,
}));

import { LocaleSwitcher } from "./locale-switcher";

afterEach(cleanup);

describe("LocaleSwitcher", () => {
  it("styles the native select with StyleX and passes the chosen locale on", () => {
    renderWithProviders(<LocaleSwitcher />);
    const select = screen.getByRole("combobox");
    expect(nonStyleXClassNames(select)).toEqual([]);
    expect(select).toHaveProperty("value", "en");
    fireEvent.change(select, { target: { value: "es" } });
    expect(setLocale).toHaveBeenCalledWith("es");
  });
});
