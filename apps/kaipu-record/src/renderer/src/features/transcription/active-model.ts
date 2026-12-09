import type { TranscriptionModelInfo, TranscriptionStatus } from "@shared/types/transcription";

/**
 * Picks the model transcription uses, in strict precedence order:
 * 1. `preferredModelId` if installed.
 * 2. `status.defaultModelId` if installed.
 * 3. The first installed model.
 * 4. The first model being downloaded.
 * 5. The default model's entry, else the first model (what the download offer shows).
 * Returns `null` when `status` is `null` or transcription is unavailable here.
 *
 * Pure: a preference that points at a removed or unknown model simply loses to a later tier,
 * so nothing has to rewrite the stored setting when a model is removed.
 */
export function resolveActiveModel(
  status: TranscriptionStatus | null,
  preferredModelId: string | null = null,
): TranscriptionModelInfo | null {
  if (!status || status.availability.status !== "available") return null;
  const { models, defaultModelId } = status;
  const installed = (m: TranscriptionModelInfo) => m.status.state === "ready";
  const preferred = preferredModelId ? models.find((m) => m.id === preferredModelId) : undefined;
  if (preferred && installed(preferred)) return preferred;
  const fallback = models.find((m) => m.id === defaultModelId);
  if (fallback && installed(fallback)) return fallback;
  return (
    models.find(installed) ??
    models.find((m) => m.status.state === "downloading") ??
    fallback ??
    models[0] ??
    null
  );
}
