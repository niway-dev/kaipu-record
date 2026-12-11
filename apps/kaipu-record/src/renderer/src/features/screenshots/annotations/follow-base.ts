import type { Annotation, BlurAnnotation, ImageAnnotation, NormalizedRect } from "./scene";

/**
 * The scene's annotations after the base moved or resized from `from` to `to` (both
 * `baseFullRect`s). A locked redaction is already part of the base's pixels, so it keeps its
 * place on the asset: the same fraction of the asset's rect, scaled with it. Every other
 * annotation is the person's own and stays where it was put, and so does a locked redaction
 * over an added image, which is baked into that image.
 *
 * Null when there is no locked redaction, so a commit then carries the placement alone.
 */
export function followBase(
  annotations: readonly Annotation[],
  from: NormalizedRect,
  to: NormalizedRect,
): Annotation[] | null {
  // Added images sit above the base: a redaction whose centre is on one is baked into that image.
  const images = annotations.filter((a): a is ImageAnnotation => a.kind === "image");
  const inside = (r: NormalizedRect, cx: number, cy: number): boolean =>
    cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
  const onBase = (a: Annotation): a is BlurAnnotation =>
    a.kind === "blur" &&
    a.locked === true &&
    !images.some((im) => inside(im, a.x + a.w / 2, a.y + a.h / 2)) &&
    a.x + a.w / 2 >= from.x &&
    a.x + a.w / 2 <= from.x + from.w &&
    a.y + a.h / 2 >= from.y &&
    a.y + a.h / 2 <= from.y + from.h;
  if (!annotations.some(onBase)) return null;
  return annotations.map((a) =>
    onBase(a)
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
