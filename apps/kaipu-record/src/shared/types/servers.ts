// Rationale and contracts: features/server-profiles.md
import type { ServerKind } from "../server-context";

export interface ServerListItem {
  origin: string;
  name: string;
  kind: ServerKind;
  webUrl: string | null;
  active: boolean;
  /** Uploads waiting in this server's queue. */
  queuedUploads: number;
}

export type ServerCheckFailure =
  | "invalid-address"
  | "insecure-address"
  | "already-added"
  | "no-connection"
  | "not-kaipu"
  | "newer-protocol"
  | "redirected";

export type ServerCheckResult =
  | { ok: true; origin: string; name: string }
  | { ok: false; reason: ServerCheckFailure; redirectOrigin?: string };

export interface ServersApi {
  list(): Promise<ServerListItem[]>;
  /** Read the discovery document at an address a person typed. Saves nothing. */
  check(address: string): Promise<ServerCheckResult>;
  /** Check again and save. */
  add(address: string): Promise<ServerCheckResult>;
  /** Make a server the active one and restart. A recording or an export asks first. */
  switchTo(origin: string): Promise<boolean>;
  /** Sign out there, then delete its folder. Never the active server, never Kaipu Cloud. */
  remove(origin: string): Promise<boolean>;
  /** Whether anything answers at the active server's address right now. */
  reachable(): Promise<boolean>;
}
