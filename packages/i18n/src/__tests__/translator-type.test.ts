import { describe, it, expect } from "vitest";
import type { Translator } from "../index";

/**
 * A type-level regression test. The assertions that matter here are the
 * `@ts-expect-error` lines: they fail the type check if `Translator` ever stops
 * scoping keys to its namespace — which is the whole reason it exists. A translator
 * typed over the entire catalog is what produced TS2589 once the catalog grew a level
 * deeper, so widening this type must break loudly rather than compile and wait.
 */
describe("Translator<N>", () => {
  const t = ((key: string) => key) as unknown as Translator<"routeError">;

  // The runtime stub is an identity function, so the value of this test is the compile-time
  // check: `tsc` fails if an `@ts-expect-error` below stops being an error.
  it("scopes keys to its namespace at compile time", () => {
    const keys = [
      t("notFound"),
      // @ts-expect-error — `ageMinutes` lives in `storageCloud`, not `routeError`.
      t("ageMinutes"),
      // @ts-expect-error — not a key in any namespace.
      t("thisKeyDoesNotExist"),
    ];
    expect(keys).toHaveLength(3);
  });
});
