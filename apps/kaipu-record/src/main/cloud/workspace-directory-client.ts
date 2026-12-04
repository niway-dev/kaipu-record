import type { CloudClientConfig } from "./catalog-client";

/**
 * Client for the account's workspace directory (spec: workspace directory, layer 2). The wire
 * types are this module's own, like `WireAsset` in the catalog client: the API is built in
 * another branch, and if its paths change only this file does.
 */

export type DirectoryError = { kind: "unauthorized" };

/** Where a workspace lives, as published. Never an absolute path: `folder` is relative to `root`. */
export type WireConnection =
  | { kind: "local" }
  | {
      kind: "cloud-folder";
      provider: string;
      account: string;
      root: string;
      folder: string;
    };

export interface WireSeenOn {
  installationId: string;
  label: string;
}

/** The body of PUT (all fields) and PATCH (the same fields, each optional on the server). */
export interface WireEntryBody {
  name: string;
  color: string;
  initials: string;
  connection: WireConnection;
  seenOn?: WireSeenOn;
}

export interface WireDirectoryEntry {
  workspaceId: string;
  name: string;
  color: string;
  initials: string;
  connection: WireConnection;
  seenOn: { installationId: string; label: string; lastSeenAt: string }[];
  publishedAt: string;
  updatedAt: string;
}

const BASE = "/api/v1/workspace-directory";

function request(
  config: CloudClientConfig,
  token: string,
  method: string,
  path: string,
  body?: WireEntryBody,
): Promise<Response> {
  return fetch(`${config.serverUrl}${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
}

function check(res: Response, what: string, tolerate: readonly number[] = []): void {
  if (res.status === 401) throw { kind: "unauthorized" } satisfies DirectoryError;
  if (!res.ok && !tolerate.includes(res.status)) throw new Error(`${what} failed: ${res.status}`);
}

const entryPath = (workspaceId: string): string => `/${encodeURIComponent(workspaceId)}`;

function hasWorkspaceId(value: unknown): value is WireDirectoryEntry {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as Record<string, unknown>)["workspaceId"] === "string"
  );
}

/** Every entry of the signed-in user. Rejects on failure: an empty list never means "could not ask". */
export async function listDirectory(
  config: CloudClientConfig,
  token: string,
): Promise<WireDirectoryEntry[]> {
  const res = await request(config, token, "GET", "");
  check(res, "directory list");
  // The API's envelope: { data: { entries }, error }.
  const json = (await res.json()) as { data?: { entries?: unknown } | null };
  const entries = json.data?.entries;
  if (!Array.isArray(entries)) throw new Error("directory list returned an invalid body");
  if (!entries.every(hasWorkspaceId)) throw new Error("directory list returned an invalid entry");
  return entries.map((entry) => ({
    ...entry,
    seenOn: (Array.isArray(entry.seenOn) ? entry.seenOn : []).filter(
      (s) => s && typeof s.installationId === "string" && typeof s.label === "string",
    ),
  }));
}

/** Create or replace. Only the "Show on my other machines" switch calls this. */
export async function putDirectoryEntry(
  config: CloudClientConfig,
  token: string,
  workspaceId: string,
  body: WireEntryBody,
): Promise<void> {
  check(await request(config, token, "PUT", entryPath(workspaceId), body), "directory publish");
}

/** Update only if the entry exists: "gone" when the user unpublished it elsewhere (404). */
export async function patchDirectoryEntry(
  config: CloudClientConfig,
  token: string,
  workspaceId: string,
  body: Partial<WireEntryBody>,
): Promise<"ok" | "gone"> {
  const res = await request(config, token, "PATCH", entryPath(workspaceId), body as WireEntryBody);
  check(res, "directory refresh", [404]);
  return res.status === 404 ? "gone" : "ok";
}

/** Delete the entry. One that is already gone is the state asked for, so 404 is fine. */
export async function deleteDirectoryEntry(
  config: CloudClientConfig,
  token: string,
  workspaceId: string,
): Promise<void> {
  check(await request(config, token, "DELETE", entryPath(workspaceId)), "directory delete", [404]);
}

/** Remove one installation's "seen on" line; the entry stays. */
export async function deleteSeenOn(
  config: CloudClientConfig,
  token: string,
  workspaceId: string,
  installationId: string,
): Promise<void> {
  check(
    await request(
      config,
      token,
      "DELETE",
      `${entryPath(workspaceId)}/seen-on/${encodeURIComponent(installationId)}`,
    ),
    "directory seen-on delete",
    [404],
  );
}
