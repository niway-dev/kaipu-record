import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import {
  assertAllowedUrl,
  assertDiskSpace,
  defaultStatfs,
  DownloadError,
  downloadVerifiedFile,
  toDownloadError,
  type StatfsImpl,
} from "../download-file";
import { renameWhenUnlocked } from "../rename-when-unlocked";
import { engineFiles, engineSizeBytes, hostEngine, type EngineRelease } from "./engine-catalog";
import { inspectEngineDir } from "./engine-locator";
import { ENGINE_NOTICES_FILE, ENGINE_NOTICES_TEXT } from "./engine-notices";

/**
 * Downloads and installs the speech engine (desktop/local-transcription).
 *
 * The archives are staged in `<root>/<version>.partial/`: downloaded, their size and SHA-256
 * checked BEFORE anything is extracted, extracted with the system `tar`, and only the files the
 * catalog names are copied into a `stage/` directory. The version handshake runs from there.
 * Only then does ONE rename move `stage/` to `<root>/<version>/`, so nothing half-installed is
 * ever at the final path. Any failure or cancel deletes the partial directory.
 */

export interface EngineStoreOptions {
  /** `userData/speech-engine`. */
  rootDir: string;
  /** Defaults to this machine's pinned engine; tests pass a small one. */
  release?: EngineRelease;
  fetchImpl?: typeof fetch;
  statfsImpl?: StatfsImpl;
  /** Lets tests serve from `http://127.0.0.1`. Production accepts `https:` only. */
  allowInsecureHttpForTests?: boolean;
  /** Unpacks `archivePath` into `destDir`. Defaults to the system `tar`. */
  extract?: (archivePath: string, destDir: string, signal: AbortSignal) => Promise<void>;
  /** Whether the engine in `dir` runs. Defaults to the locator's version handshake. */
  handshake?: (dir: string) => Promise<boolean>;
}

export interface EngineInstallOptions {
  /** Reinstall even when the files are there (an installed engine whose handshake fails). */
  force?: boolean;
  signal?: AbortSignal;
  /** Called with each chunk's size while the archive downloads. */
  onBytes?: (bytes: number) => void;
}

const PARTIAL_SUFFIX = ".partial";
/** Free space needed, as a multiple of the archive: the archive, its extracted tree and the copy. */
const DISK_SPACE_FACTOR = 5;

/** The system `tar`, by absolute path. Windows: see desktop/local-transcription, Gotchas. */
function tarCommand(archivePath: string, destDir: string): { command: string; args: string[] } {
  if (process.platform !== "win32") {
    return { command: "/usr/bin/tar", args: ["-xjf", archivePath, "-C", destDir] };
  }
  return {
    command: join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"),
    args: ["-xf", relative(destDir, archivePath)],
  };
}

/** Unpacks with the system `tar` (no shell), killed when `signal` aborts. */
export function extractWithTar(
  archivePath: string,
  destDir: string,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolveExtract, reject) => {
    // `abort` fires once: a signal already aborted would never reach the listener below.
    if (signal.aborted) {
      reject(new Error("tar was stopped"));
      return;
    }
    const { command, args } = tarCommand(archivePath, destDir);
    const child = spawn(command, args, {
      cwd: destDir,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8");
    });
    const onAbort = () => child.kill("SIGKILL");
    signal.addEventListener("abort", onAbort, { once: true });
    const done = (error?: Error) => {
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolveExtract();
    };
    child.on("error", (error) => done(error));
    child.on("close", (code) => {
      if (signal.aborted) done(new Error("tar was stopped"));
      else if (code === 0) done();
      else done(new Error(`tar exited with ${code}: ${stderr.trim()}`));
    });
  });
}

export class EngineStore {
  private readonly rootDir: string;
  private readonly release: EngineRelease;
  private readonly fetchImpl: typeof fetch;
  private readonly statfsImpl: StatfsImpl;
  private readonly allowInsecureHttp: boolean;
  private readonly extract: NonNullable<EngineStoreOptions["extract"]>;
  private readonly handshake: NonNullable<EngineStoreOptions["handshake"]>;
  private inflight: Promise<string> | null = null;

  constructor(options: EngineStoreOptions) {
    this.rootDir = resolve(options.rootDir);
    this.release = options.release ?? hostEngine();
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.statfsImpl = options.statfsImpl ?? defaultStatfs;
    this.allowInsecureHttp = options.allowInsecureHttpForTests ?? false;
    this.extract = options.extract ?? extractWithTar;
    this.handshake =
      options.handshake ??
      (async (dir) => (await inspectEngineDir(dir, { release: this.release })).available);
    this.cleanStale();
  }

  /** `<root>/<version>`: where the engine is, once installed. */
  get installDir(): string {
    return join(this.rootDir, this.release.version);
  }

  /** The install directory, only when every file of the engine is there. */
  locate(): string | null {
    const dir = this.installDir;
    return engineFiles(this.release).every((file) => existsSync(join(dir, file))) ? dir : null;
  }

  /**
   * Download and install the engine; resolves with the install directory. Calls made while one
   * install runs share its promise (and so its signal and progress callback). Resolves at once
   * when the engine is already installed, unless `force` is set. The new engine is verified and
   * staged first; only then is the old directory removed and the new one renamed into place. A
   * failure before that leaves the old directory alone; one between the remove and the rename
   * leaves no engine, and the next status offers the download again.
   */
  install(options: EngineInstallOptions = {}): Promise<string> {
    if (this.inflight) return this.inflight;
    if (options.signal?.aborted) {
      return Promise.reject(new DownloadError("cancelled", "The download was cancelled."));
    }
    const installed = options.force ? null : this.locate();
    if (installed) return Promise.resolve(installed);

    const promise = this.run(options).finally(() => {
      this.inflight = null;
    });
    this.inflight = promise;
    return promise;
  }

  /** Delete `*.partial` directories a crash left behind. Skips the one being written. */
  cleanStale(): void {
    if (this.inflight) return;
    let names: string[];
    try {
      names = readdirSync(this.rootDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(PARTIAL_SUFFIX)) continue;
      try {
        rmSync(join(this.rootDir, name), { recursive: true, force: true });
      } catch {
        // One undeletable leftover must not stop the app from starting; the next launch retries.
      }
    }
  }

  private async run({ signal: outer, onBytes }: EngineInstallOptions): Promise<string> {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    outer?.addEventListener("abort", onAbort, { once: true });
    const { signal } = controller;
    const { release } = this;
    const partial = join(this.rootDir, `${release.version}${PARTIAL_SUFFIX}`);
    try {
      for (const archive of release.archives) {
        assertAllowedUrl(archive.url, this.allowInsecureHttp);
      }
      await mkdir(this.rootDir, { recursive: true });
      await assertDiskSpace(
        this.rootDir,
        engineSizeBytes(release) * DISK_SPACE_FACTOR,
        `The speech engine ${release.version}`,
        this.statfsImpl,
      );
      await rm(partial, { recursive: true, force: true, maxRetries: 5 });
      await mkdir(partial, { recursive: true });

      for (const archive of release.archives) {
        await downloadVerifiedFile({
          url: archive.url,
          name: archive.archiveName,
          sizeBytes: archive.sizeBytes,
          sha256: archive.sha256,
          path: join(partial, archive.archiveName),
          signal,
          fetchImpl: this.fetchImpl,
          allowInsecureHttp: this.allowInsecureHttp,
          onBytes: (bytes) => onBytes?.(bytes),
        });
      }

      // Every archive's bytes are the pinned ones. Only now are they unpacked.
      const staged = join(partial, "stage");
      for (const [index, archive] of release.archives.entries()) {
        const extracted = join(partial, `extracted-${index}`);
        await mkdir(extracted, { recursive: true });
        await this.step(signal, "Could not unpack the speech engine.", () =>
          this.extract(join(partial, archive.archiveName), extracted, signal),
        );
        await this.step(signal, "The speech engine archive is not what was expected.", () =>
          this.keepFiles(archive.files, extracted, staged),
        );
      }
      await this.step(signal, "Could not unpack the speech engine.", () =>
        writeFile(join(staged, ENGINE_NOTICES_FILE), ENGINE_NOTICES_TEXT, "utf8"),
      );
      const works = await this.step(signal, "Could not run the speech engine.", () =>
        this.handshake(staged),
      );
      // The version probe cannot be aborted, so a cancel can land while it runs and make it
      // report "unavailable". That is a cancellation, not an engine failure.
      if (signal.aborted) throw new DownloadError("cancelled", "The download was cancelled.");
      if (!works) {
        throw new DownloadError(
          "engine-failed-to-start",
          "The downloaded speech engine did not pass its version check.",
        );
      }

      // A leftover (incomplete) install would make the rename fail on a non-empty directory.
      await rm(this.installDir, { recursive: true, force: true, maxRetries: 5 });
      // Not cancellable: the old engine is gone. The caller checks for a cancel after the install.
      await renameWhenUnlocked(staged, this.installDir);
      // The engine is installed: a leftover the delete cannot remove is for `cleanStale`, and
      // must not turn a finished install into a failed one.
      await rm(partial, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
      return this.installDir;
    } catch (error) {
      // A failed cleanup must not replace the error that ended the install (a cancel stays one).
      await rm(partial, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
      throw toDownloadError(error, signal);
    } finally {
      outer?.removeEventListener("abort", onAbort);
    }
  }

  /** Runs one install step; its own failures become `engine-failed-to-start`, an abort `cancelled`. */
  private async step<T>(signal: AbortSignal, message: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof DownloadError) throw error;
      if (signal.aborted) throw new DownloadError("cancelled", "The download was cancelled.");
      throw new DownloadError("engine-failed-to-start", message, { cause: error });
    }
  }

  /** Copies the kept files out of an unpacked archive; refuses anything but regular files. */
  private async keepFiles(
    files: Readonly<Record<string, string>>,
    sourceRoot: string,
    destRoot: string,
  ): Promise<void> {
    const executables = new Set([this.release.cli, this.release.versionTool]);
    for (const [file, archived] of Object.entries(files)) {
      const source = join(sourceRoot, archived);
      const stat = await lstat(source);
      if (!stat.isFile()) throw new Error(`${file} is not a regular file`);
      const dest = join(destRoot, file);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(source, dest);
      if (executables.has(file)) await chmod(dest, 0o755);
    }
  }
}
