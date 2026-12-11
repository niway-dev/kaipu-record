import type { Annotation, NormalizedRect } from "./scene";

/**
 * The scene's annotations after the base moved or resized from `from` to `to` (both
 * `baseFullRect`s). A locked redaction is already part of the base's pixels, so it keeps its
 * place on the asset: the same fraction of the asset's rect, scaled with it. Every other
 * annotation is the person's own and stays where it was put.
 *
 * Null when there is no locked redaction, so a commit then carries the placement alone.
 */
export function followBase(
  annotations: readonly Annotation[],
  from: NormalizedRect,
  to: NormalizedRect,
): Annotation[] | null {
  if (!annotations.some((a) => a.kind === "blur" && a.locked)) return null;
  return annotations.map((a) =>
    a.kind === "blur" && a.locked
      ? {
          ...a,
          x: to.x + ((a.x - from.x) / from.w) * to.w,
          y: to.y + ((a.y - from.y) / from.h) * to.h,
          w: (a.w / from.w) * to.w,
          h: (a.h / from.h) * to.h,
        }
      : a,
  );
}
