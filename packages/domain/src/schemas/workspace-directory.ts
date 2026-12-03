import { z } from "zod";
import { TAG_COLORS } from "../constants/tags";

export const DIRECTORY_MAX_ENTRIES = 100;
export const DIRECTORY_MAX_SEEN_ON = 20;
export const DIRECTORY_NAME_MAX = 100;
export const DIRECTORY_LABEL_MAX = 60;
export const DIRECTORY_PATH_MAX = 300;

/** The providers of the desktop connection model (SyncProvider, NIW2-912). */
export const DIRECTORY_PROVIDERS = [
  "google-drive",
  "onedrive",
  "icloud",
  "cloud-provider",
] as const;
export const directoryProviderSchema = z.enum(DIRECTORY_PROVIDERS);

function hasControlChar(value: string): boolean {
  return [...value].some((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });
}

const DRIVE_LETTER = /^[A-Za-z]:/;
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

function looksAbsolute(value: string): boolean {
  return (
    value.startsWith("/") ||
    value.startsWith("\\") ||
    value === "~" ||
    value.startsWith("~/") ||
    DRIVE_PATH.test(value)
  );
}

const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !hasControlChar(v), "Control characters are not allowed")
    .refine((v) => !looksAbsolute(v), "An absolute path is never published");

export const directoryFolderSchema = z
  .string()
  .min(1)
  .max(DIRECTORY_PATH_MAX)
  .refine((v) => !hasControlChar(v), "Control characters are not allowed")
  .refine(
    (v) => !looksAbsolute(v) && !DRIVE_LETTER.test(v) && !v.includes("\\"),
    "The folder must be relative",
  )
  .refine((v) => !v.split("/").some((s) => s === ".."), "The folder must not contain '..'");

export const directoryConnectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("local") }).strict(),
  z
    .object({
      kind: z.literal("cloud-folder"),
      provider: directoryProviderSchema,
      account: text(DIRECTORY_PATH_MAX, 0),
      root: text(DIRECTORY_PATH_MAX, 0),
      folder: directoryFolderSchema,
    })
    .strict(),
]);
export type DirectoryConnection = z.infer<typeof directoryConnectionSchema>;

export const installationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

// The server stamps lastSeenAt, not the client: a clock on another machine
// must not reorder the list.
export const seenOnInputSchema = z
  .object({ installationId: installationIdSchema, label: text(DIRECTORY_LABEL_MAX) })
  .strict();
export type SeenOnInput = z.infer<typeof seenOnInputSchema>;

export const seenOnLineSchema = z.object({
  installationId: installationIdSchema,
  label: z.string(),
  lastSeenAt: z.string().datetime(),
});
export type SeenOnLine = z.infer<typeof seenOnLineSchema>;

export const workspaceIdSchema = z.string().uuid();

const entryFields = {
  name: text(DIRECTORY_NAME_MAX),
  color: z.enum(TAG_COLORS),
  initials: z
    .string()
    .trim()
    .min(1)
    .max(4)
    .refine((v) => !hasControlChar(v), "Control characters are not allowed"),
  connection: directoryConnectionSchema,
};

export const publishEntrySchema = z
  .object({ ...entryFields, seenOn: seenOnInputSchema.optional() })
  .strict();
export type PublishEntryInput = z.infer<typeof publishEntrySchema>;

export const refreshEntrySchema = z
  .object({
    name: entryFields.name.optional(),
    color: entryFields.color.optional(),
    initials: entryFields.initials.optional(),
    connection: entryFields.connection.optional(),
    seenOn: seenOnInputSchema.optional(),
  })
  .strict();
export type RefreshEntryInput = z.infer<typeof refreshEntrySchema>;

export const directoryEntrySchema = z.object({
  workspaceId: workspaceIdSchema,
  ...entryFields,
  seenOn: z.array(seenOnLineSchema),
  publishedAt: z.date(),
  updatedAt: z.date(),
});
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>;

export function mergeSeenOn(
  lines: readonly SeenOnLine[],
  seen: SeenOnInput,
  now: Date,
): SeenOnLine[] {
  const next = lines.filter((l) => l.installationId !== seen.installationId);
  next.push({
    installationId: seen.installationId,
    label: seen.label,
    lastSeenAt: now.toISOString(),
  });
  next.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  return next.slice(0, DIRECTORY_MAX_SEEN_ON);
}

export class DirectoryLimitError extends Error {
  constructor() {
    super(`An account keeps at most ${DIRECTORY_MAX_ENTRIES} published workspaces`);
    this.name = "DirectoryLimitError";
  }
}
