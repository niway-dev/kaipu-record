import { spawn } from "child_process";
import { readFile, rm } from "fs/promises";
import { fileURLToPath } from "url";
import type { Display, Rectangle } from "electron";
import type { CapturedImage, ScreenSource } from "./screenshot-capture";

/**
 * Linux on Wayland: no app can read the screen directly. The xdg-desktop-portal
 * `Screenshot` call is the sanctioned way. With `interactive: false` GNOME asks the user
 * once ("Allow screenshots?") and then answers silently, so it serves every capture mode.
 * The portal writes the shot to the user's Pictures folder; we read it and delete it.
 *
 * No D-Bus library is added: `gdbus` ships with GLib on every GNOME desktop. One
 * `gdbus monitor` watches the portal's signals before the call, so the `Response` cannot
 * arrive before we listen for it.
 */

const PORTAL_DEST = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const PORTAL_TIMEOUT_MS = 30_000;

export type PortalGrab =
  | { kind: "captured"; png: Buffer }
  /** The user denied or cancelled the portal dialog. */
  | { kind: "cancelled" }
  /** No portal here (no gdbus, no xdg-desktop-portal): the caller falls back. */
  | { kind: "unavailable"; reason: string };

/** True when the session is Wayland, whatever display server Electron itself runs on. */
export function isWaylandSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.XDG_SESSION_TYPE === "wayland" || Boolean(env.WAYLAND_DISPLAY);
}

/**
 * Finds this request's `Response` in `gdbus monitor` output, for example:
 * `/org/freedesktop/portal/desktop/request/1_23/kaipu7: org.freedesktop.portal.Request.Response (uint32 0, {'uri': <'file:///home/u/Pictures/Screenshot.png'>})`
 * Returns null until the matching line is complete.
 */
export function parsePortalResponse(
  output: string,
  token: string,
): { code: number; uri: string | null } | null {
  for (const line of output.split("\n")) {
    if (!line.includes(`/${token}:`) || !line.includes("Request.Response")) continue;
    const code = /\(uint32 (\d+)/.exec(line);
    if (!code) continue;
    const uri = /'uri': <'([^']+)'>/.exec(line);
    return { code: Number(code[1]), uri: uri ? uri[1]! : null };
  }
  return null;
}

export interface PortalDeps {
  spawn: typeof spawn;
  readFile(path: string): Promise<Buffer>;
  remove(path: string): Promise<void>;
  token(): string;
  timeoutMs: number;
}

const realPortalDeps: PortalDeps = {
  spawn,
  readFile: (path) => readFile(path),
  remove: (path) => rm(path, { force: true }),
  token: () => `kaipu${process.pid}x${Date.now().toString(36)}`,
  timeoutMs: PORTAL_TIMEOUT_MS,
};

/** One non-interactive screenshot of the whole desktop through the portal. Never throws. */
export async function grabDesktopViaPortal(deps: PortalDeps = realPortalDeps): Promise<PortalGrab> {
  const token = deps.token();
  const response = await new Promise<{ code: number; uri: string | null } | PortalGrab>(
    (resolve) => {
      let output = "";
      let settled = false;
      const monitor = deps.spawn("gdbus", ["monitor", "--session", "--dest", PORTAL_DEST], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      const finish = (value: { code: number; uri: string | null } | PortalGrab): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        monitor.kill();
        resolve(value);
      };
      const timer = setTimeout(
        () => finish({ kind: "unavailable", reason: "portal timed out" }),
        deps.timeoutMs,
      );
      monitor.on("error", (error) => finish({ kind: "unavailable", reason: error.message }));
      monitor.on("exit", () => finish({ kind: "unavailable", reason: "gdbus monitor exited" }));
      monitor.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const parsed = parsePortalResponse(output, token);
        if (parsed) finish(parsed);
      });
      // `gdbus monitor` prints its header once it is subscribed; call only then.
      monitor.stdout?.once("data", () => {
        const call = deps.spawn(
          "gdbus",
          [
            "call",
            "--session",
            "--dest",
            PORTAL_DEST,
            "--object-path",
            PORTAL_PATH,
            "--method",
            "org.freedesktop.portal.Screenshot.Screenshot",
            "",
            `{'interactive': <false>, 'handle_token': <'${token}'>}`,
          ],
          { stdio: "ignore" },
        );
        call.on("error", (error) => finish({ kind: "unavailable", reason: error.message }));
        call.on("exit", (code) => {
          if (code !== 0) finish({ kind: "unavailable", reason: `portal call exited ${code}` });
        });
      });
    },
  );
  if ("kind" in response) return response;
  // 1 = the user cancelled, 2 = denied or failed: both end the capture quietly.
  if (response.code !== 0 || !response.uri) return { kind: "cancelled" };
  const path = fileURLToPath(response.uri);
  try {
    return { kind: "captured", png: await deps.readFile(path) };
  } catch (error) {
    return {
      kind: "unavailable",
      reason: `cannot read ${path}: ${String(error)}`,
    };
  } finally {
    await deps.remove(path).catch(() => {});
  }
}

/** The bounding box of every display, in global DIP. */
function desktopBounds(displays: readonly Display[]): Rectangle {
  const left = Math.min(...displays.map((d) => d.bounds.x));
  const top = Math.min(...displays.map((d) => d.bounds.y));
  const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width));
  const bottom = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Splits one whole-desktop image into one `ScreenSource` per display, so the shared
 * desktopCapturer path (match by `display_id`, then crop) runs unchanged. The scale comes
 * from the image itself: GNOME hands back physical pixels for the whole layout.
 */
export function desktopImageToSources(
  image: CapturedImage,
  displays: readonly Display[],
): ScreenSource[] {
  if (displays.length === 0 || image.isEmpty()) return [];
  const desktop = desktopBounds(displays);
  const size = image.getSize();
  const scaleX = size.width / desktop.width;
  const scaleY = size.height / desktop.height;
  return displays.map((display) => {
    const x = Math.round((display.bounds.x - desktop.x) * scaleX);
    const y = Math.round((display.bounds.y - desktop.y) * scaleY);
    const rect = {
      x,
      y,
      width: Math.min(Math.round(display.bounds.width * scaleX), size.width - x),
      height: Math.min(Math.round(display.bounds.height * scaleY), size.height - y),
    };
    return {
      id: `screen:${display.id}:0`,
      display_id: String(display.id),
      thumbnail: image.crop(rect),
    };
  });
}
