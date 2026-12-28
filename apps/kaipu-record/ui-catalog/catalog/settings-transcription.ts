import { catalog, type Step } from "../types";

const page: Step = { navigate: "/settings/transcription" };
const auto = (on: boolean): Step => ({
  call: "updateSettings",
  args: [{ autoTranscribeRecordings: on }],
});

/**
 * Settings → Transcription (`#/settings/transcription`). The page's own look is the `page` state. The model
 * offer inside it follows what main reports about the speech model and the engine, so each of
 * its five looks has a profile that pins it with `KAIPU_TRANSCRIPTION` (unpackaged builds only;
 * see `src/main/transcription/dev-override.ts`). While pinned, nothing downloads or is removed.
 */
export const settingsTranscription = catalog("settingsTranscription", {
  page: {
    profile: "transcription",
    how: "Open the page: the heading, its subtitle and the Speech model section.",
    steps: [page],
    demonstrates: ["settingsTranscription.page:default"],
  },
  "model-missing": {
    profile: "transcription-missing",
    how: "With the model pinned as not installed, open the page: the Speech model section carries the “Not installed” badge, the download size and folder, and a Download button.",
    steps: [page],
    demonstrates: ["settingsTranscription.model:missing"],
  },
  "model-downloading": {
    profile: "transcription-downloading",
    how: "With the download pinned at 42%, open the page: the Speech model section carries the “Downloading” badge, a progress bar and a Cancel button.",
    steps: [page],
    demonstrates: ["settingsTranscription.model:downloading"],
  },
  "model-ready": {
    profile: "transcription-ready",
    how: "With the model pinned as installed, open the page: the Speech model section carries the “Installed” badge, “Installed. Transcribing runs on this Mac, offline.” and a Remove button.",
    steps: [page],
    demonstrates: ["settingsTranscription.model:ready", "settingsTranscription.autoTranscribe:on"],
  },
  "model-failed": {
    profile: "transcription-failed",
    how: "With the download pinned as failed, open the page: the Speech model section carries the “Download failed” badge, the error text and a Try again button.",
    steps: [page],
    demonstrates: ["settingsTranscription.model:failed"],
  },
  "model-unavailable": {
    profile: "transcription-unavailable",
    how: "With the engine pinned as unable to run here, open the page: the Speech model section carries the “Not available” badge and says local transcription is not available on this Mac or platform yet.",
    steps: [page],
    demonstrates: ["settingsTranscription.model:unavailable"],
  },
  "auto-off": {
    profile: "transcription-ready",
    how: "With the model pinned as installed, turn off “Transcribe recordings automatically” and open the page: the Automatic transcription section above the Speech model shows the switch off.",
    steps: [auto(false), page],
    demonstrates: ["settingsTranscription.autoTranscribe:off"],
    after: [auto(true)],
  },
});
