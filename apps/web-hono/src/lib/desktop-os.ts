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
 * "linux" means x86_64 desktop Linux, the only build we ship. ChromeOS, any other architecture the
 * user agent names (`aarch64`, `armv*`, `i686`, `ppc64le`, `riscv64`) and touch devices stay
 * "other", so they are never featured an installer that will not run. Chrome's reduced user agent
 * says `x86_64` on every Linux architecture, so ARM Chrome cannot be told apart from here.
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
  // No user agent to read (only `userAgentData`): trust the platform. Otherwise it must say x86_64.
  const x86_64 = ua === "" || /x86_64|x86-64|amd64|\bx64\b/i.test(ua);
  if (isLinux && x86_64 && !NOT_DESKTOP.test(ua) && (nav.maxTouchPoints ?? 0) <= 1) return "linux";
  return "other";
}

/** ChromeOS reports "X11; CrOS x86_64"; ARM Linux can still say `aarch64` next to an `x86_64` token. */
const NOT_DESKTOP = /\bCrOS\b|aarch64|\barm/i;
