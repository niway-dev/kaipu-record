import { _electron as electron, test, type ElectronApplication, type Page } from "@playwright/test";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { closeOrReport, QUIT_DEADLINE_MS, sampleProcess } from "./quit-watchdog";
import { SHUTDOWN_DEADLINE_MARKER } from "../../src/main/shutdown";

/** Electron's stderr is kept for the quit-hang report; only the most recent part matters. */
const STDERR_TAIL_BYTES = 64 * 1024;

/**
 * Keep `body` with the running test's report, or print it when no test is running (the
 * `verify/` proof scripts launch the app outside Playwright's runner).
 */
async function attachEvidence(name: string, body: string): Promise<void> {
  try {
    await test.info().attach(name, { body, contentType: "text/plain" });
  } catch {
    console.error(`[e2e] ${name}:\n${body}`);
  }
}

const APP_ROOT = path.resolve(__dirname, "..", "..");
const MAIN_ENTRY = path.join(APP_ROOT, "out", "main", "index.js");
const VIDEO_FIXTURE = path.join(APP_ROOT, "e2e", "fixtures", "sample.mp4");
const IMAGE_FIXTURE = path.join(APP_ROOT, "e2e", "fixtures", "sample.png");

/** The seeded recording's id (its filename stem) and known duration (seconds). */
export const RECORDING_ID = "e2e-sample";
export const RECORDING_DURATION = 3;

/** The seeded screenshot's id (its filename stem). A `.png` classifies as `kind: "screenshot"`. */
export const SCREENSHOT_ID = "e2e-shot";

/**
 * Stable asset ids for the seeded fixtures. The library's detail route is keyed by `assetId`
 * (`/library/:assetId`), not by the filename-derived local id, so the sidecars are seeded with
 * these rather than letting the vault mint random ones — a minted id is unknowable to a test
 * that has to navigate before the first read. Any non-empty string works as an id; UUIDs match
 * what the vault mints in production.
 */
export const RECORDING_ASSET_ID = "e2e0a5e7-0000-4000-8000-0000000000c1";
export const SCREENSHOT_ASSET_ID = "e2e0a5e7-0000-4000-8000-000000000550";

/** Resolve the local id (filename stem) that owns `assetId`, by reading the vault's sidecars. */
export async function localIdForAssetId(vaultDir: string, assetId: string): Promise<string> {
  const metaDir = path.join(vaultDir, ".kaipu");
  for (const entry of await readdir(metaDir)) {
    if (!entry.endsWith(".json") || entry.endsWith(".edit.json")) continue;
    const meta = JSON.parse(await readFile(path.join(metaDir, entry), "utf-8")) as {
      assetId?: string;
    };
    if (meta.assetId === assetId) return path.basename(entry, ".json");
  }
  throw new Error(`no sidecar in ${metaDir} carries assetId ${assetId}`);
}

/**
 * Seed a temp vault with both fixtures so they list and open:
 *   - `<recording>.mp4` + a `.kaipu/<id>.json` sidecar with a positive durationSeconds
 *     (what makes a recording editable — see LibraryDetailPage).
 *   - `<screenshot>.png` + a `.kaipu/<id>.json` sidecar. `.png` files classify as
 *     `kind: "screenshot"` in the vault (LibraryVault.describe), so the detail page shows the
 *     "Edit"/"Copy" screenshot actions.
 * Seeding both at launch (rather than after) avoids any list-refresh race: the library reads
 * the vault fresh on mount.
 */
async function seedVault(vaultDir: string): Promise<void> {
  await mkdir(path.join(vaultDir, ".kaipu"), { recursive: true });

  await copyFile(VIDEO_FIXTURE, path.join(vaultDir, `${RECORDING_ID}.mp4`));
  await writeFile(
    path.join(vaultDir, ".kaipu", `${RECORDING_ID}.json`),
    JSON.stringify({
      sidecarVersion: 2,
      assetId: RECORDING_ASSET_ID,
      title: "E2E Sample",
      durationSeconds: RECORDING_DURATION,
      createdAt: 1_700_000_000_000,
    }),
  );

  await copyFile(IMAGE_FIXTURE, path.join(vaultDir, `${SCREENSHOT_ID}.png`));
  await writeFile(
    path.join(vaultDir, ".kaipu", `${SCREENSHOT_ID}.json`),
    JSON.stringify({
      sidecarVersion: 2,
      assetId: SCREENSHOT_ASSET_ID,
      title: "E2E Shot",
      createdAt: 1_700_000_000_000,
    }),
  );
}

/**
 * Launch the built app fully isolated: a throwaway userData whose `preferences.json`
 * points at a throwaway vault seeded with the fixture. `--user-data-dir` makes Electron
 * put `app.getPath("userData")` in our temp dir, so vault-location.ts reads OUR
 * preferences and never the developer's real profile or ~/Videos/Kaipu Record.
 */
export interface LaunchOptions {
  /** Used only by `verify/` (PR proof). Playwright finalizes the .webm when the app closes. */
  recordVideoDir?: string;
  /**
   * Merged over `{ locale: "en" }` into the profile's `settings.json` before launch. The UI
   * catalog uses it to start on one side of a settings gate (`recordingMode`, …).
   */
  settings?: Record<string, unknown>;
  /** Fills the throwaway vault before launch. Default: the suite's two fixtures. */
  seedVault?: (vaultDir: string) => Promise<void>;
  /**
   * Runs after the profile's `preferences.json` and `settings.json` are written and before
   * launch, so a test can replace them or add files beside them (`workspace-settings.json`).
   */
  seedUserData?: (userDataDir: string, vaultDir: string) => Promise<void>;
  /** Extra environment for Electron, over the runner's own (`KAIPU_FLAG_OVERRIDES`, …). */
  env?: Record<string, string>;
  /** Extra Electron/Chromium switches, after the user-data dir. */
  extraArgs?: string[];
  /**
   * `KAIPU_DISABLE_SCREEN_CAPTURE=1` (default true). Only a run that records a real take
   * turns it off, because without it the app asks macOS for screen capture.
   */
  disableScreenCapture?: boolean;
  /**
   * Launch the app folder (its package.json `main`) instead of the main script. Electron then
   * reads the app's name and version from package.json, so the status bar shows the real
   * version (V0.16.0) rather than Electron's own; the UI catalog needs that, the suite does not.
   */
  launchAppDir?: boolean;
  /**
   * Called with the app as soon as Electron is up, before `launchApp` waits for the first
   * window. A test that must observe every window from its creation (not only the first)
   * attaches its `app.on("window")` and process listeners here.
   */
  onLaunch?: (app: ElectronApplication) => void;
}

export async function launchApp(options: LaunchOptions = {}): Promise<{
  app: ElectronApplication;
  page: Page;
  vaultDir: string;
  userDataDir: string;
  teardown: () => Promise<void>;
}> {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "kaipu-e2e-user-"));
  const vaultDir = await mkdtemp(path.join(tmpdir(), "kaipu-e2e-vault-"));
  await (options.seedVault ?? seedVault)(vaultDir);
  await writeFile(
    path.join(userDataDir, "preferences.json"),
    JSON.stringify({ vaultDirectory: vaultDir }),
  );
  // Pin the UI locale so assertions are deterministic. A fresh profile otherwise
  // seeds its locale from `app.getLocale()` (settings-store.ts) — English on CI
  // runners, Spanish on a local machine — which would flip every user-facing
  // string. Seeding settings.json with `locale: "en"` (the language these tests
  // assert in) makes the suite independent of the runner's OS locale.
  await writeFile(
    path.join(userDataDir, "settings.json"),
    JSON.stringify({ locale: "en", ...options.settings }),
  );
  await options.seedUserData?.(userDataDir, vaultDir);

  // Electron's Chromium sandbox needs a SUID helper that headless CI runners lack, so the
  // app fails to launch there without --no-sandbox. Disable it only under CI, never locally.
  const entry = options.launchAppDir ? APP_ROOT : MAIN_ENTRY;
  const args = [entry, `--user-data-dir=${userDataDir}`, ...(options.extraArgs ?? [])];
  if (process.env.CI) args.push("--no-sandbox");

  // No test in this suite records anything, so the app must not ask macOS for screen
  // capture on its way to the Record page (the default route). Without this, every launch
  // raises a system permission dialog and a full run stacks one per test.
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...options.env,
  };
  if (options.disableScreenCapture ?? true) env.KAIPU_DISABLE_SCREEN_CAPTURE = "1";
  else delete env.KAIPU_DISABLE_SCREEN_CAPTURE;
  const app = await electron.launch({
    args,
    env,
    // Used only by `verify/` (PR proof). Playwright finalizes the .webm when the app closes.
    ...(options.recordVideoDir ? { recordVideo: { dir: options.recordVideoDir } } : {}),
  });

  // Why this instrumentation exists.
  //
  // Twice the suite has died with `Target page, context or browser has been closed`
  // mid-click, on a locator already reported visible, enabled and stable, and on a
  // different test each time. Playwright reports that the target went away; it cannot say
  // whether Electron exited, crashed, or was killed, and that is precisely the missing
  // fact. `firstWindow()` is also a race when the app owns several windows, so a closed
  // window is worth naming too.
  //
  // These handlers add no behaviour and cannot fail a test. They only make the next
  // occurrence self-describing in the CI log instead of sending someone back here.
  let closedDeliberately = false;
  const pid = app.process().pid ?? -1;
  let stderrTail = "";
  app.process().stderr?.on("data", (chunk: Buffer | string) => {
    stderrTail = (stderrTail + String(chunk)).slice(-STDERR_TAIL_BYTES);
  });
  app.process().once("exit", (code, signal) => {
    if (closedDeliberately) return;
    console.error(
      `[e2e] Electron pid=${pid} exited on its own: code=${code ?? "null"} ` +
        `signal=${signal ?? "null"}. The test was still using it.`,
    );
  });
  app.on("window", (window) => {
    window.once("close", () => {
      if (closedDeliberately) return;
      console.error(`[e2e] a window closed while the test was still running: ${window.url()}`);
    });
  });

  options.onLaunch?.(app);

  const page = await app.firstWindow();

  return {
    app,
    page,
    vaultDir,
    userDataDir,
    // The quit itself is bounded. `app.close()` asks the main process for `app.quit()` and
    // waits for the process to exit; when the quit lands 3.5–4.5 s after launch, in the
    // window where the app pre-loads its overlay and shade windows, the process sometimes
    // never exits (NIW2-548, five release-candidate runs). Left alone that costs the test's
    // 120 s plus the worker teardown's 120 s and fails the run with an error outside any
    // test. `closeOrReport` samples the hung main process, attaches the stack and stderr,
    // kills it and fails the test, so a hang costs ~20 s, retries, and leaves evidence.
    teardown: async () => {
      closedDeliberately = true;
      try {
        await closeOrReport({
          close: () => app.close(),
          deadlineMs: QUIT_DEADLINE_MS,
          sample: () => sampleProcess(pid),
          kill: () => {
            app.process().kill("SIGKILL");
          },
          stderr: () => stderrTail,
          attach: attachEvidence,
        });
        // The app has its own net: past `QUIT_DEADLINE_MS` in `src/main/shutdown.ts` it logs
        // what is still open and exits by itself. That reads as a clean close here, so the
        // log line is the only trace. A quit that needed the net is still a defect: fail,
        // with the line that names what kept the quit waiting.
        if (stderrTail.includes(SHUTDOWN_DEADLINE_MARKER)) {
          await attachEvidence("quit-deadline-stderr", stderrTail);
          throw new Error(
            "[e2e] the app only quit because its shutdown deadline forced it (NIW2-548). " +
              "The windows it still had open are in the quit-deadline-stderr attachment.",
          );
        }
      } finally {
        await rm(userDataDir, { recursive: true, force: true });
        await rm(vaultDir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * A fresh profile opens with the onboarding takeover — a full-window `aria-modal` dialog
 * that intercepts pointer events over the whole app, so it must be dismissed before any
 * interaction. The window can resolve before React mounts it, so wait for the dialog
 * (rather than an immediate isVisible check that races the mount), press Escape, which
 * closes it from any step (there is no skip link before Permissions are granted), and
 * wait for the dialog to detach. If it never appears (already dismissed), proceed.
 *
 * Leaving the takeover before its Privacy step owes the person that step once, as a notice
 * over the app (NIW2-849), and it covers the app just as the takeover did. It is dismissed
 * here too, unless `notice: "keep"` asks to leave it up (the catalog's notice state).
 */
export async function dismissOnboarding(
  page: Page,
  options: { notice?: "dismiss" | "keep" } = {},
): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Onboarding" });
  try {
    await dialog.waitFor({ state: "visible", timeout: 10_000 });
  } catch {
    return;
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  if (options.notice === "keep") return;
  const notice = page.getByRole("alertdialog", { name: "Your recordings are yours" });
  try {
    await notice.waitFor({ state: "visible", timeout: 5_000 });
  } catch {
    return;
  }
  await page.keyboard.press("Escape");
  await notice.waitFor({ state: "detached" });
}

/**
 * Enter the video editor for the seeded recording: dismiss onboarding, hash-navigate to the
 * recording's detail page (the app uses createHashRouter), then click the real "Edit video"
 * button so the flow is genuinely end-to-end.
 */
export async function openEditor(page: Page): Promise<void> {
  await dismissOnboarding(page);
  await page.evaluate((assetId) => {
    location.hash = `#/library/${assetId}`;
  }, RECORDING_ASSET_ID);
  await page.getByRole("button", { name: "Edit video" }).click();
  // Wait for the editor route, not just any <video>: the recording's page has its own video
  // preview, so a bare `waitForSelector("video")` could return before the editor mounted. A
  // test that then asked for the "Export" button found the page's seven "Export a copy for …"
  // cards instead and failed in strict mode (CI run 41405170429).
  await page.waitForFunction(() => location.hash.startsWith("#/editor/video/"));
  await page.waitForSelector("video");
}

/**
 * Enter the screenshot editor for the seeded screenshot. The editor reads its image from
 * react-router `state` (an ImageSource); a bare hash navigation to `/screenshot-editor`
 * arrives stateless and redirects away, so the only reliable entry is the real "Edit image"
 * button in the detail page's header actions (which passes the state). The viewer also has an
 * icon-only overlay button with the same name, so the lookup is scoped to the header actions
 * area. Waits until the editor's Save control is present (the toolbar has rendered).
 */
export async function openScreenshotEditor(page: Page): Promise<void> {
  await dismissOnboarding(page);
  await page.evaluate((assetId) => {
    location.hash = `#/library/${assetId}`;
  }, SCREENSHOT_ASSET_ID);
  await page
    .locator('[data-ui-area="libraryDetail.actions"]')
    .getByRole("button", { name: "Edit image" })
    .click();
  await page.getByRole("button", { name: /^Save/ }).waitFor({ state: "visible" });
}
