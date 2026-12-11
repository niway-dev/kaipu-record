export type DesktopOs = "mac" | "windows" | "linux" | "other";

interface NavigatorLike {
  userAgentData?: { platform?: string; mobile?: boolean };
  userAgent?: string;
  maxTouchPoints?: number;
}

/**
 * Which desktop installer to feature. Prefers `navigator.userAgentData.platform` (Chromium) and
 * falls back to the user agent. Phones and tablets are "other": an iPad reports itself as a Mac,
 * so a touch screen on a "Mac" gives it away. "other" shows every download equally.
 *
 * "linux" means x86_64 desktop Linux, the only build we ship. ChromeOS, ARM (`aarch64`, `armv*`)
 * and touch devices stay "other", so they are never featured an installer that will not run.
 */
export function detectDesktopOs(nav: NavigatorLike | undefined): DesktopOs {
  if (!nav) return "other";
  const ua = nav.userAgent ?? "";
  if (nav.userAgentData?.mobile || /android|iphone|ipad|ipod|mobile/i.test(ua)) return "other";

  const platform = (nav.userAgentData?.platform ?? "").toLowerCase();
  if (platform === "macos") return "mac";
  if (platform === "windows") return "windows";

  if (/macintosh|mac os x/i.test(ua)) return (nav.maxTouchPoints ?? 0) > 1 ? "other" : "mac";
  if (/windows/i.test(ua)) return "windows";

  const isLinux = platform === "linux" || /linux/i.test(ua);
  if (isLinux && !NOT_X86_64_DESKTOP.test(ua) && (nav.maxTouchPoints ?? 0) <= 1) return "linux";
  return "other";
}

/** ChromeOS reports "X11; CrOS"; ARM Linux reports `aarch64` or `armv7l`/`armv8l`. */
const NOT_X86_64_DESKTOP = /\bCrOS\b|aarch64|\barm/i;
