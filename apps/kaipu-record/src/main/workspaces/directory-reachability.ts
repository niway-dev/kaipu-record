import { isAbsolute, join, relative, resolve } from "node:path";
import type { DirectoryVerdict } from "@shared/types/workspaces";
import type { WireConnection } from "../cloud/workspace-directory-client";
import { boundedProbe, SYNCED_PROBE_TIMEOUT_MS } from "./sync-state";

/** What the machine says about itself; injectable so each row is testable on any host. */
export interface ReachabilityEnv {
  home: string;
  platform: NodeJS.Platform;
  /** Metadata only: never lists a directory or reads a file. */
  exists(path: string): Promise<boolean>;
  /** How long one `exists` may take; a cloud-provider path can stall. Defaults to the synced-folder bound. */
  probeMs?: number;
}

export interface Reachability {
  verdict: DirectoryVerdict;
  /** Only for `open`: the folder inside the provider's root. */
  path?: string;
  platform?: "linux" | "windows" | "other";
}

const SHARED_DRIVES = "Shared drives";
/** The roots Google Drive for desktop mounts under an account folder. */
const GOOGLE_DRIVE_ROOTS: readonly string[] = ["My Drive", SHARED_DRIVES];
/** Email-like: the provider names its folder after the signed-in account. */
const ACCOUNT_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

function validAccount(account: string): boolean {
  return ACCOUNT_PATTERN.test(account) && !account.includes("..");
}

function validFolder(folder: string): boolean {
  return (
    !folder.includes("\u0000") &&
    !folder.includes("\\") &&
    !/^[/~]/.test(folder) &&
    !/^[A-Za-z]:/.test(folder) &&
    !folder.split("/").includes("..")
  );
}

function platformName(platform: NodeJS.Platform): "linux" | "windows" | "other" {
  return platform === "linux" ? "linux" : platform === "win32" ? "windows" : "other";
}

/** True when `path` is `root` or below it. */
export function stayedInside(root: string, path: string): boolean {
  const inside = relative(root, path);
  return !(inside === ".." || inside.startsWith("../") || isAbsolute(inside));
}

/** Metadata probe bounded by the remaining budget; a silent provider answers "timeout". */
function probe(
  env: ReachabilityEnv,
  path: string,
  remainingMs: number,
): Promise<boolean | "timeout"> {
  if (remainingMs <= 0) return Promise.resolve("timeout");
  const answer = env.exists(path).catch(() => false);
  return boundedProbe<boolean | "timeout">(answer, "timeout", remainingMs);
}

/**
 * Whether this machine can open a directory entry, from the entry alone and without reading
 * media (features/workspace-directory). The entry comes from the network, so `account`, `root` and
 * `folder` are validated before any of them becomes a path, and the resolved path must stay
 * inside the provider's root.
 */
export async function reachabilityOf(
  connection: WireConnection,
  env: ReachabilityEnv,
): Promise<Reachability> {
  if (connection.kind === "local" || connection.provider !== "google-drive") {
    return { verdict: "choose-copy" };
  }
  const { account } = connection;
  let { root, folder } = connection;
  if (
    root === "" &&
    folder.startsWith(`${SHARED_DRIVES}/`) &&
    folder.length > SHARED_DRIVES.length + 1
  ) {
    root = SHARED_DRIVES;
    folder = folder.slice(SHARED_DRIVES.length + 1);
  }
  if (!validAccount(account) || !GOOGLE_DRIVE_ROOTS.includes(root) || !validFolder(folder)) {
    return { verdict: "invalid" };
  }
  if (env.platform !== "darwin") {
    return {
      verdict: "unsupported-platform",
      platform: platformName(env.platform),
    };
  }
  const accountRoot = join(env.home, "Library", "CloudStorage", `GoogleDrive-${account}`);
  const providerRoot = join(accountRoot, root);
  const path = resolve(providerRoot, folder);
  if (!stayedInside(providerRoot, path)) return { verdict: "invalid" };
  const deadline = Date.now() + (env.probeMs ?? SYNCED_PROBE_TIMEOUT_MS);
  const hasAccount = await probe(env, accountRoot, deadline - Date.now());
  if (hasAccount === "timeout") return { verdict: "waiting-sync" };
  if (!hasAccount) return { verdict: "install-drive" };
  const hasFolder = await probe(env, path, deadline - Date.now());
  if (hasFolder === "timeout" || !hasFolder) return { verdict: "waiting-sync" };
  return { verdict: "open", path };
}
