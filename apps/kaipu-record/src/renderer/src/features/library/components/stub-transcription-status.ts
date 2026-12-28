import { vi } from "vitest";
import type { TranscriptionStatus } from "@shared/types/transcription";

const realElectronApi = window.electronAPI;

/**
 * Stubs `window.electronAPI.getTranscriptionStatus` with one default model in the given state,
 * for the Library card and row tests. Returns the spy; the caller restores `window.electronAPI`.
 */
export function stubTranscriptionStatus(
  modelState: "ready" | "missing",
  availability: TranscriptionStatus["availability"] = { status: "available" },
): ReturnType<typeof vi.fn> {
  const getTranscriptionStatus = vi.fn(async () => ({
    availability,
    defaultModelId: "m",
    models: [
      {
        id: "m",
        label: "Parakeet",
        languages: ["en"],
        sizeBytes: 1,
        location: "/m",
        license: { name: "l", attribution: "a", url: "u" },
        status: { state: modelState },
      },
    ],
    job: null,
  }));
  window.electronAPI = { ...realElectronApi, getTranscriptionStatus };
  return getTranscriptionStatus;
}
