/**
 * StyleX emits hashed atomic class names such as `x1e2nbdu`. A Tailwind utility (`text-xs`) never
 * matches that shape, so a component that still styles itself with utilities fails here.
 * Lucide icons add their own `lucide*` classes; those are not styling and are ignored.
 */
const STYLEX_CLASS = /^x[0-9a-z]+$/;
const LIBRARY_CLASS = /^lucide/;

/** The class names an element carries, split the way the DOM splits them. */
export function classNamesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

/** The StyleX class names an element carries itself (not its children). */
export function styleXClassNames(element: Element): string[] {
  return classNamesOf(element).filter((name) => STYLEX_CLASS.test(name));
}

/** Every class name under `root` (inclusive) that is neither StyleX output nor a library class. */
export function nonStyleXClassNames(root: Element): string[] {
  const elements = [root, ...root.querySelectorAll("[class]")];
  return elements.flatMap((element) =>
    classNamesOf(element).filter((name) => !STYLEX_CLASS.test(name) && !LIBRARY_CLASS.test(name)),
  );
}
