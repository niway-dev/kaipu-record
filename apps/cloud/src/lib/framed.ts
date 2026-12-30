/**
 * Whether another page holds this one in a frame, where a click can be stolen. The static hosting
 * sets no response headers and a `<meta>` policy cannot carry `frame-ancestors`, so the app itself
 * refuses to render there. It needs this script to draw anything, so a frame that blocks scripts
 * gets an empty page too.
 */
export function isFramed(win: { self: unknown; top: unknown } = window): boolean {
  return win.top !== win.self;
}
