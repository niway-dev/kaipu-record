/**
 * Linux on a Wayland session runs Kaipu through XWayland (`--ozone-platform=x11`).
 *
 * Kaipu's floating windows (control bar, camera bubble, capture toast, capture overlays)
 * need to sit at a position the app picks and stay above other windows. Native Wayland
 * gives an app neither: the compositor places every window and ignores always-on-top.
 * Under XWayland GNOME honors both, `globalShortcut` and the click hook work for X11
 * windows, and screen pixels still come from the portal (Chromium picks PipeWire from
 * the session type, not from its own display backend).
 *
 * `KAIPU_NATIVE_WAYLAND=1`, or an explicit `--ozone-platform` on the command line, keeps
 * native Wayland.
 */
export function shouldForceXWayland(input: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  hasOzoneSwitch: boolean;
}): boolean {
  if (input.platform !== "linux" || input.hasOzoneSwitch) return false;
  if (input.env.KAIPU_NATIVE_WAYLAND === "1") return false;
  return input.env.XDG_SESSION_TYPE === "wayland" || Boolean(input.env.WAYLAND_DISPLAY);
}
