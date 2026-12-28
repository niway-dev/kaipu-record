import { spawn } from "child_process";
import { readFile, rm } from "fs/promises";
import { homedir } from "os";
import { isAbsolute, relative } from "path";
import { fileURLToPath } from "url";
import type { Display, Rectangle } from "electron";
import { isWaylandSession } from "../linux-display-server";
import type { CapturedImage, ScreenSource } from "./screenshot-capture";

export { isWaylandSession };

/**
 * Linux on Wayland: no app can read the screen directly. The xdg-desktop-portal
 * `Screenshot` call is the sanctioned way. With `interactive: false` GNOME asks the user
 * once ("Allow screenshots?") and then answers silently, so it serves every capture mode.
 * The portal writes the shot to the user's Pictures folder; we read it and delete it.
 *
 * No D-Bus library is added; two system CLIs do it. The portal sends its `Response` as a
 * unicast signal to the caller only, so a plain subscriber (`gdbus monitor`) never sees it
 * (checked on GNOME 51). `busctl monitor` becomes a bus monitor and sees every message,
 * including unicast ones; it starts before the `gdbus call`, so the `Response` cannot
 * arrive before we listen for it.
 */

const PORTAL_DEST = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const PORTAL_TIMEOUT_MS = 30_000;
/** After a timeout the dialog may still be answered: keep listening this long to delete the file. */
const LATE_CLEANUP_MS = 5 * 60_000;

export type PortalGrab =
  | { kind: "captured"; png: Buffer }
  /** The user denied or cancelled the portal dialog. */
  | { kind: "cancelled" }
  /** No portal here (no busctl, no xdg-desktop-portal), or no answer in time: the caller falls back. */
  | { kind: "unavailable"; reason: string };

type PortalResponse = { code: number; uri: string | null };

/**
 * Finds this request's `Response` in `busctl monitor --json=short` output (one JSON message
 * per line), for example
 * `{"type":"signal","path":"/org/freedesktop/portal/desktop/request/1_23/kaipu7","member":"Response","payload":{"type":"ua{sv}","data":[0,{"uri":{"type":"s","data":"file:///home/u/Pictures/Screenshot.png"}}]}}`.
 * Returns null until a complete matching line has arrived.
 */
export function parsePortalResponse(output: string, token: string): PortalResponse | null {
  const lines = output.split("\n");
  // The last element is an unfinished line (or "") until its newline arrives.
  for (const line of lines.slice(0, -1)) {
    if (!line.includes(`/${token}"`) || !line.includes('"Response"')) continue;
    try {
      const message = JSON.parse(line) as {
        type?: string;
        path?: string;
        member?: string;
        payload?: { data?: [number, { uri?: { data?: unknown } }?] };
      };
      if (message.type !== "signal" || message.member !== "Response") continue;
      if (!message.path?.endsWith(`/${token}`)) continue;
      const [code, results] = message.payload?.data ?? [];
      if (typeof code !== "number") continue;
      const uri = results?.uri?.data;
      return { code, uri: typeof uri === "string" ? uri : null };
    } catch {
      continue;
    }
  }
  return null;
}

/** The file the portal wrote, when it is a local file under the user's home; null otherwise. */
export function portalFilePath(uri: string, home: string = homedir()): string | null {
  let path: string;
  try {
    path = fileURLToPath(uri);
  } catch {
    return null;
  }
  const inside = relative(home, path);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return null;
  return path;
}

export interface PortalDeps {
  spawn: typeof spawn;
  readFile(path: string): Promise<Buffer>;
  remove(path: string): Promise<void>;
  token(): string;
  home: string;
  timeoutMs: number;
  lateCleanupMs: number;
}

const realPortalDeps: PortalDeps = {
  spawn,
  readFile: (path) => readFile(path),
  remove: (path) => rm(path, { force: true }),
  token: () => `kaipu${process.pid}x${Date.now().toString(36)}`,
  home: homedir(),
  timeoutMs: PORTAL_TIMEOUT_MS,
  lateCleanupMs: LATE_CLEANUP_MS,
};

/** One non-interactive screenshot of the whole desktop through the portal. Never throws. */
export async function grabDesktopViaPortal(
  overrides: Partial<PortalDeps> = {},
): Promise<PortalGrab> {
  const deps: PortalDeps = { ...realPortalDeps, ...overrides };
  const token = deps.token();
  const deleteLate = (response: PortalResponse): void => {
    const path = response.uri ? portalFilePath(response.uri, deps.home) : null;
    if (path) void deps.remove(path).catch(() => {});
  };
  const response = await new Promise<PortalResponse | PortalGrab>((resolve) => {
    let output = "";
    let settled = false;
    let timedOut = false;
    const monitor = deps.spawn("busctl", ["--user", "monitor", "--json=short", PORTAL_DEST], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const stop = (): void => {
      clearTimeout(timer);
      clearTimeout(lateTimer);
      monitor.kill();
    };
    const finish = (value: PortalResponse | PortalGrab): void => {
      if (settled) return;
      settled = true;
      stop();
      resolve(value);
    };
    let lateTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      // Answer now so the capture can fall back, but keep the monitor up: if the user still
      // answers the dialog, the portal writes a file that only we know to delete.
      timedOut = true;
      settled = true;
      resolve({ kind: "unavailable", reason: "portal timed out" });
      lateTimer = setTimeout(stop, deps.lateCleanupMs);
    }, deps.timeoutMs);
    monitor.on("error", (error) => finish({ kind: "unavailable", reason: error.message }));
    monitor.on("exit", () => {
      if (timedOut) clearTimeout(lateTimer);
      finish({ kind: "unavailable", reason: "busctl monitor exited" });
    });
    monitor.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const parsed = parsePortalResponse(output, token);
      if (!parsed) return;
      if (timedOut) {
        stop();
        deleteLate(parsed);
        return;
      }
      finish(parsed);
    });
    // `busctl monitor` prints its own `Hello` once it is attached to the bus; call only then.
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
  });
  if ("kind" in response) return response;
  // 1 = the user cancelled, 2 = denied or failed: both end the capture quietly.
  if (response.code !== 0 || !response.uri) return { kind: "cancelled" };
  const path = portalFilePath(response.uri, deps.home);
  if (!path) return { kind: "unavailable", reason: `unexpected portal file ${response.uri}` };
  try {
    return { kind: "captured", png: await deps.readFile(path) };
  } catch (error) {
    return { kind: "unavailable", reason: `cannot read ${path}: ${String(error)}` };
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
