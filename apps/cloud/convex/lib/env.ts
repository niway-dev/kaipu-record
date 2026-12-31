/**
 * The only file that reads `process.env`. Values are parsed when a request runs, never when a module
 * loads: Convex loads `http.ts` on deploy, and a fresh deployment has no variables yet.
 */
import type { EnforcedLimits } from "@kaipu/domain/schemas";
import { z } from "zod";

const optionalText = z.string().min(1).optional();

const list = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== ""),
  );

const rawSchema = z
  .object({
    BETTER_AUTH_SECRET: z.string().min(32),
    CONVEX_SITE_URL: z.url(),
    SITE_URL: z
      .url()
      // Email links are built by appending a path to it.
      .refine((url) => !/[?#]/.test(url), "must not have a query string or a fragment")
      .optional(),
    SERVER_NAME: optionalText,
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
    EMAIL_PROVIDER: z.enum(["none", "resend"]).default("none"),
    RESEND_API_KEY: optionalText,
    AUTH_EMAIL_FROM: optionalText,
    AUTH_EMAIL_REPLY_TO: optionalText,
    SIGNUP_MODE: z.enum(["allowlist", "open"]).default("allowlist"),
    ADMIN_USER_IDS: list,
  })
  .superRefine((raw, ctx) => {
    const missing = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (raw.GOOGLE_CLIENT_ID && !raw.GOOGLE_CLIENT_SECRET) {
      missing("GOOGLE_CLIENT_SECRET", "required when GOOGLE_CLIENT_ID is set");
    }
    if (raw.GOOGLE_CLIENT_SECRET && !raw.GOOGLE_CLIENT_ID) {
      missing("GOOGLE_CLIENT_ID", "required when GOOGLE_CLIENT_SECRET is set");
    }
    if (raw.EMAIL_PROVIDER === "resend") {
      if (!raw.RESEND_API_KEY) missing("RESEND_API_KEY", "required when EMAIL_PROVIDER=resend");
      if (!raw.AUTH_EMAIL_FROM) missing("AUTH_EMAIL_FROM", "required when EMAIL_PROVIDER=resend");
    }
  });

export interface Env {
  authSecret: string;
  /** Public origin without a trailing slash: Better Auth base URL, email links, discovery. */
  siteUrl: string;
  serverName: string;
  google: { clientId: string; clientSecret: string } | null;
  email: { apiKey: string; from: string; replyTo?: string } | null;
  signup: { mode: "allowlist" | "open" };
  adminUserIds: string[];
}

export class ConfigError extends Error {
  constructor(problems: string) {
    super(`invalid deployment variables: ${problems}`);
    this.name = "ConfigError";
  }
}

/** An empty string is an unset variable: a shell `env set NAME` with no input leaves one behind. */
function read(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

export function getEnv(): Env {
  const parsed = rawSchema.safeParse({
    BETTER_AUTH_SECRET: read(process.env.BETTER_AUTH_SECRET),
    CONVEX_SITE_URL: read(process.env.CONVEX_SITE_URL),
    SITE_URL: read(process.env.SITE_URL),
    SERVER_NAME: read(process.env.SERVER_NAME),
    GOOGLE_CLIENT_ID: read(process.env.GOOGLE_CLIENT_ID),
    GOOGLE_CLIENT_SECRET: read(process.env.GOOGLE_CLIENT_SECRET),
    EMAIL_PROVIDER: read(process.env.EMAIL_PROVIDER),
    RESEND_API_KEY: read(process.env.RESEND_API_KEY),
    AUTH_EMAIL_FROM: read(process.env.AUTH_EMAIL_FROM),
    AUTH_EMAIL_REPLY_TO: read(process.env.AUTH_EMAIL_REPLY_TO),
    SIGNUP_MODE: read(process.env.SIGNUP_MODE),
    ADMIN_USER_IDS: read(process.env.ADMIN_USER_IDS),
  });
  if (!parsed.success) {
    // Names and reasons only: a Zod issue never carries the value.
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  const raw = parsed.data;
  const siteUrl = (raw.SITE_URL ?? raw.CONVEX_SITE_URL).replace(/\/+$/, "");
  return {
    authSecret: raw.BETTER_AUTH_SECRET,
    siteUrl,
    serverName: raw.SERVER_NAME ?? new URL(siteUrl).hostname,
    google:
      raw.GOOGLE_CLIENT_ID && raw.GOOGLE_CLIENT_SECRET
        ? { clientId: raw.GOOGLE_CLIENT_ID, clientSecret: raw.GOOGLE_CLIENT_SECRET }
        : null,
    email:
      raw.EMAIL_PROVIDER === "resend" && raw.RESEND_API_KEY && raw.AUTH_EMAIL_FROM
        ? {
            apiKey: raw.RESEND_API_KEY,
            from: raw.AUTH_EMAIL_FROM,
            ...(raw.AUTH_EMAIL_REPLY_TO ? { replyTo: raw.AUTH_EMAIL_REPLY_TO } : {}),
          }
        : null,
    signup: { mode: raw.SIGNUP_MODE },
    adminUserIds: raw.ADMIN_USER_IDS,
  };
}

/** The four variables that configure the bucket. Either all are set or none is. */
const STORAGE_VARIABLES = [
  "R2_ENDPOINT",
  "R2_BUCKET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
] as const;

const storageSchema = z.object({
  R2_ENDPOINT: z.url(),
  R2_BUCKET: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
});

export interface StorageEnv {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * The bucket variables, apart from `getEnv`: the cleanup jobs run without any auth variable.
 * Returns null when none is set, which is a normal state (uploads unavailable).
 */
export function getStorageEnv(): StorageEnv | null {
  const raw = Object.fromEntries(
    STORAGE_VARIABLES.map((name) => [name, read(process.env[name])] as const),
  );
  const missing = STORAGE_VARIABLES.filter((name) => raw[name] === undefined);
  if (missing.length === STORAGE_VARIABLES.length) return null;
  if (missing.length > 0) {
    throw new ConfigError(
      missing.map((name) => `${name}: required when another R2_ variable is set`).join("; "),
    );
  }
  const parsed = storageSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return {
    endpoint: parsed.data.R2_ENDPOINT,
    bucket: parsed.data.R2_BUCKET,
    accessKeyId: parsed.data.R2_ACCESS_KEY_ID,
    secretAccessKey: parsed.data.R2_SECRET_ACCESS_KEY,
  };
}

/** `true`, `false` or unset. Anything else is a mistake to report, never a silent "off". */
const limitFlag = z
  .enum(["true", "false"])
  .optional()
  .transform((value) => value === "true");

const limitsSchema = z.object({ PLANS_ENFORCED: limitFlag, STORAGE_QUOTA_ENFORCED: limitFlag });

/** The limits this server enforces. With neither variable set it enforces none. */
export function getLimits(): EnforcedLimits {
  const parsed = limitsSchema.safeParse({
    PLANS_ENFORCED: read(process.env.PLANS_ENFORCED),
    STORAGE_QUOTA_ENFORCED: read(process.env.STORAGE_QUOTA_ENFORCED),
  });
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return {
    plans: parsed.data.PLANS_ENFORCED,
    storageQuota: parsed.data.STORAGE_QUOTA_ENFORCED,
  };
}

/** A shorter shared secret could be guessed, so it counts as unset. */
export const MIN_SHARED_SECRET_LENGTH = 32;
const warnedShortSecrets = new Set<string>();

/** A secret another service of ours holds too: null when unset or too short to be one. */
function sharedSecret(name: "OPS_API_SECRET" | "WEB_PROXY_SECRET"): string | null {
  const secret = read(process.env[name]);
  if (secret === undefined) return null;
  if (secret.length >= MIN_SHARED_SECRET_LENGTH) return secret;
  if (!warnedShortSecrets.has(name)) {
    warnedShortSecrets.add(name);
    console.error(
      `${name}: shorter than ${MIN_SHARED_SECRET_LENGTH} characters, so it counts as unset`,
    );
  }
  return null;
}

/**
 * The secret the ops panel and this server share. Null when unset, the self-hosted case, and when
 * too short to be one: both turn the ops link off.
 */
export function getOpsSecret(): string | null {
  return sharedSecret("OPS_API_SECRET");
}

/**
 * The secret a proxy in front of this server proves itself with, so that its word about the
 * visitor's address is taken. Null when unset, the self-hosted case, and when too short.
 */
export function getWebProxySecret(): string | null {
  return sharedSecret("WEB_PROXY_SECRET");
}

let warnedBadOpsUrl = false;

/**
 * The origin of a bare one: `https`, or `http` on this machine, so the secret never crosses a
 * network in clear. A path, query, fragment or user would change where a request goes, so null.
 */
function bareOrigin(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) return null;
  // Compared as a whole: a bare `?` or `#` leaves `search` and `hash` empty.
  return url.href === `${url.origin}/` ? url.origin : null;
}

/** Where to ask for the flag decisions, or null when this server has no ops panel. */
export function getOpsLink(): { origin: string; secret: string } | null {
  const url = read(process.env.OPS_URL);
  const secret = getOpsSecret();
  if (url === undefined || secret === null) return null;
  const origin = bareOrigin(url);
  if (origin !== null) return { origin, secret };
  // Every flags request reads this, so once. The value is not logged: it can carry a password.
  if (!warnedBadOpsUrl) {
    warnedBadOpsUrl = true;
    console.error(
      "OPS_URL: must be a bare https origin, with no path or query, so no flags are read",
    );
  }
  return null;
}
