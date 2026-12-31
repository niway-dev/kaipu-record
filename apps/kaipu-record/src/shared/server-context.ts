/**
 * Which server this run talks to (features/server-profiles), the pure rules. In `src/shared`, so the
 * preload bundle loads it: no value import from a workspace package (CLAUDE.md preload rule).
 */

/** Kaipu Cloud is built into the app; every server a person adds is `custom`. */
export type ServerKind = "kaipu-cloud" | "custom";

export const KAIPU_CLOUD_NAME = "Kaipu Cloud";

/** The active server, fixed for the run: switching restarts the app. */
export interface ServerContext {
  kind: ServerKind;
  origin: string;
  name: string;
  /** Its web app; null when unknown. */
  webUrl: string | null;
  /** Whether the server's discovery document offers uploads; null when it was never read. */
  cloudUploads: boolean | null;
}

export const DEFAULT_SERVER_CONTEXT: ServerContext = {
  kind: "kaipu-cloud",
  origin: "",
  name: KAIPU_CLOUD_NAME,
  webUrl: null,
  cloudUploads: null,
};

/**
 * Whether the app offers uploads. On Kaipu Cloud the release flag decides, unless the server says
 * it cannot take them. On any other server its discovery document decides alone: the flag comes
 * from Kaipu's own PostHog, which knows nothing about that server.
 */
export function resolveServerUploads(
  server: Pick<ServerContext, "kind" | "cloudUploads">,
  flag: boolean,
): boolean {
  if (server.kind === "custom") return server.cloudUploads === true;
  return server.cloudUploads !== false && flag;
}

/** Process argument main hands every renderer window; the preload reads it back. */
export const SERVER_CONTEXT_ARG = "--kaipu-server=";

export function serverContextArg(context: ServerContext): string {
  return `${SERVER_CONTEXT_ARG}${encodeURIComponent(JSON.stringify(context))}`;
}

/** Kaipu Cloud with nothing known when the argument is absent or malformed. */
export function readServerContextArg(argv: readonly string[]): ServerContext {
  const arg = argv.find((entry) => entry.startsWith(SERVER_CONTEXT_ARG));
  if (arg === undefined) return DEFAULT_SERVER_CONTEXT;
  try {
    const value = JSON.parse(
      decodeURIComponent(arg.slice(SERVER_CONTEXT_ARG.length)),
    ) as Partial<ServerContext>;
    if (value.kind !== "kaipu-cloud" && value.kind !== "custom") return DEFAULT_SERVER_CONTEXT;
    return {
      kind: value.kind,
      origin: typeof value.origin === "string" ? value.origin : "",
      name: typeof value.name === "string" ? value.name : KAIPU_CLOUD_NAME,
      webUrl: typeof value.webUrl === "string" ? value.webUrl : null,
      cloudUploads: typeof value.cloudUploads === "boolean" ? value.cloudUploads : null,
    };
  } catch {
    return DEFAULT_SERVER_CONTEXT;
  }
}

const REDACTED_SERVER = "[server]";

/**
 * What an event may say about the server: its kind, and never the address or name a person typed.
 * Every occurrence of `hidden` inside any string or key is replaced. A copy; the input is
 * untouched.
 */
export function redactServer<T extends Record<string, unknown>>(
  properties: T,
  kind: ServerKind,
  hidden: readonly string[],
): T {
  // Longest first, so an origin goes whole rather than leaving its scheme behind.
  const needles = [...hidden]
    .filter((value) => value.length >= 4)
    .sort((a, b) => b.length - a.length);
  const scrubText = (value: string): string =>
    needles.reduce(
      (text, needle) => text.replace(new RegExp(escapeRegExp(needle), "gi"), REDACTED_SERVER),
      value,
    );
  const scrub = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return scrubText(value);
    if (value === null || typeof value !== "object" || depth > 12) return value;
    if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1));
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        isAddressKey(key) ? scrubText(key) : key,
        scrub(item, depth + 1),
      ]),
    );
  };
  return { ...(scrub(properties, 0) as T), server_kind: kind };
}

/**
 * Only a key shaped like an address is rewritten. The app's own keys (`product`, `surface`) and
 * PostHog's (`distinct_id`, `$set`) are plain words that a server's name may well contain, and
 * renaming one loses the event or detaches it from its person.
 */
function isAddressKey(key: string): boolean {
  return !key.startsWith("$") && /[.:]/.test(key);
}

/** The strings that identify a server: its addresses, their hosts and the name its owner gave it. */
export function serverIdentityStrings(server: {
  origin: string;
  name: string;
  webUrl?: string | null;
}): string[] {
  const addresses = [server.origin, server.webUrl ?? ""].flatMap((url) => [url, hostnameOf(url)]);
  // The default name of a self-hosted server is the product's own: it identifies nobody, and
  // hiding it would blank "kaipu" out of every event.
  const name = server.name.toLowerCase() === "kaipu" ? "" : server.name;
  return [...addresses, name].filter(
    // A loopback host is this computer, not somebody's server.
    (value) => value !== "" && value !== "localhost" && value !== "127.0.0.1",
  );
}

/**
 * The same for an address still being typed. A single word is not a server yet, and hiding it
 * would blank that word out of every later event.
 */
export function typedAddressStrings(address: string): string[] {
  const text = address.trim();
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    if (!url.hostname.includes(".")) return [];
    return serverIdentityStrings({ origin: url.origin, name: "" });
  } catch {
    return [];
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
