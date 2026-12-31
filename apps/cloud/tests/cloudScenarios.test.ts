/**
 * The application's cloud scenarios, run against the Convex repositories: the same table of
 * cases, with the two in-memory database fakes replaced. Storage and access stay fake.
 */
import { vi } from "vitest";

vi.mock("../../../packages/application/src/cloud/fakes", async (importOriginal) => {
  const fakes = await importOriginal<object>();
  const { makeConvexAssets, makeConvexPurge } = await import("./cloudHarness");
  return { ...fakes, makeFakeAssets: makeConvexAssets, makeFakePurge: makeConvexPurge };
});

await import("../../../packages/application/src/cloud/cloud.test");
