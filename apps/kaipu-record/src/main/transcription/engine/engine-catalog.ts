/**
 * The speech engine the app downloads (desktop/local-transcription): one pinned sherpa-onnx
 * release, with its archives per platform. Size and SHA-256 fix the exact bytes; serving an
 * archive from another host later changes `url` only. A bump is a deliberate change here.
 */

export interface EngineArchive {
  /** The file name of the archive; also the name the download is written under. */
  archiveName: string;
  url: string;
  sizeBytes: number;
  /** Lowercase hex SHA-256 of the archive. */
  sha256: string;
  /** Kept from the archive: path in the install directory -> path in the archive. */
  files: Readonly<Record<string, string>>;
}

export interface EngineRelease {
  /** The sherpa-onnx release, without the leading `v`. */
  version: string;
  /** Relative to the install directory, like every path below. */
  cli: string;
  /** Ships next to the CLI and is the only binary that prints the release version. */
  versionTool: string;
  /** Where the engine's shared libraries are. */
  libDir: string;
  archives: readonly EngineArchive[];
}

export const PINNED_ENGINE_VERSION = "1.13.8";

const RELEASE_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${PINNED_ENGINE_VERSION}`;

/** A release tarball: `<topDir>.tar.bz2`, one directory with `bin/` and `lib/`. */
function tarball(
  target: string,
  pin: Pick<EngineArchive, "sizeBytes" | "sha256">,
  files: readonly string[],
): EngineArchive {
  const topDir = `sherpa-onnx-v${PINNED_ENGINE_VERSION}-${target}`;
  return {
    archiveName: `${topDir}.tar.bz2`,
    url: `${RELEASE_URL}/${topDir}.tar.bz2`,
    ...pin,
    files: Object.fromEntries(files.map((file) => [file, `${topDir}/${file}`])),
  };
}

const POSIX_ENGINE = {
  version: PINNED_ENGINE_VERSION,
  cli: "bin/sherpa-onnx-offline",
  versionTool: "bin/sherpa-onnx-version",
  libDir: "lib",
} as const;

const DARWIN_ARM64: EngineRelease = {
  ...POSIX_ENGINE,
  archives: [
    tarball(
      "osx-arm64-shared-no-tts",
      {
        sizeBytes: 18_252_168,
        sha256: "91b96512c4fa1960f8a9ed5360a6c8dda53a4b5015d0590244f14086a234557a",
      },
      [
        POSIX_ENGINE.cli,
        POSIX_ENGINE.versionTool,
        "lib/libonnxruntime.dylib",
        "lib/libsherpa-onnx-c-api.dylib",
        "lib/libsherpa-onnx-cxx-api.dylib",
      ],
    ),
  ],
};

const LINUX_X64: EngineRelease = {
  ...POSIX_ENGINE,
  archives: [
    tarball(
      "linux-x64-shared-no-tts",
      {
        sizeBytes: 24_802_494,
        sha256: "d0f96c8b65c6cd0974fada22737e337de81bc8cd2abbec2e39caf358b1eec5fc",
      },
      [POSIX_ENGINE.cli, POSIX_ENGINE.versionTool, "lib/libonnxruntime.so"],
    ),
  ],
};

/** The two upstream wheels, because they are zip files: see desktop/local-transcription. */
const WIN32_X64: EngineRelease = {
  version: PINNED_ENGINE_VERSION,
  cli: "bin/sherpa-onnx-offline.exe",
  versionTool: "bin/sherpa-onnx-version.exe",
  libDir: "bin",
  archives: [
    {
      archiveName: `sherpa_onnx_bin-${PINNED_ENGINE_VERSION}-py3-none-win_amd64.whl`,
      url: `https://files.pythonhosted.org/packages/38/b9/ad8cd468f0adb37f2701c5067d5b19b141bf815c6434a8749b02d688f3b9/sherpa_onnx_bin-${PINNED_ENGINE_VERSION}-py3-none-win_amd64.whl`,
      sizeBytes: 18_148_074,
      sha256: "9549d3c1a9ec325fb7315006407ffde5bdeee99f3625c03d0b7967009e869a9a",
      files: {
        "bin/sherpa-onnx-offline.exe": `sherpa_onnx_bin-${PINNED_ENGINE_VERSION}.data/data/Scripts/sherpa-onnx-offline.exe`,
        "bin/sherpa-onnx-version.exe": `sherpa_onnx_bin-${PINNED_ENGINE_VERSION}.data/data/Scripts/sherpa-onnx-version.exe`,
      },
    },
    {
      archiveName: `sherpa_onnx_core-${PINNED_ENGINE_VERSION}-py3-none-win_amd64.whl`,
      url: `https://files.pythonhosted.org/packages/94/38/64356ad97f68fffcf01fe7545407ad18a2ea86c1ffae5b0950f7fac73638/sherpa_onnx_core-${PINNED_ENGINE_VERSION}-py3-none-win_amd64.whl`,
      sizeBytes: 16_903_581,
      sha256: "5579e80196d516e6dae23c8f629292ce3142ab8869925d32b94612fd86f93733",
      files: { "bin/onnxruntime.dll": "sherpa_onnx/lib/onnxruntime.dll" },
    },
  ],
};

export const ENGINE_RELEASES: Readonly<Record<string, EngineRelease>> = {
  "darwin-arm64": DARWIN_ARM64,
  "linux-x64": LINUX_X64,
  "win32-x64": WIN32_X64,
};

/** The engine that runs on `platform`/`arch`, or null where there is none. */
export function engineFor(platform: string, arch: string): EngineRelease | null {
  return ENGINE_RELEASES[`${platform}-${arch}`] ?? null;
}

/**
 * This machine's engine. Where there is none the locator reports `unsupported-platform` and
 * nothing is offered or downloaded, so the fallback only keeps the callers free of null checks.
 */
export function hostEngine(): EngineRelease {
  return engineFor(process.platform, process.arch) ?? DARWIN_ARM64;
}

/** Every installed file, relative to the install directory. */
export function engineFiles(release: EngineRelease): string[] {
  return release.archives.flatMap((archive) => Object.keys(archive.files));
}

/** What the whole engine downloads. */
export function engineSizeBytes(release: EngineRelease): number {
  return release.archives.reduce((sum, archive) => sum + archive.sizeBytes, 0);
}
