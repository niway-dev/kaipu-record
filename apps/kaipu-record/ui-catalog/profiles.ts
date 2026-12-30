import type { FlagOverrides } from "../src/shared/flag-overrides";
import type { Requires } from "./types";

/**
 * Named launch profiles. The runner groups catalog states by profile and launches the app
 * once per profile, in the order below, with a throwaway userData and vault.
 *
 * Most gates do not need a profile of their own: a setting is flipped at runtime with
 * `call updateSettings`, a recording setting with `call updateRecordingSettings`, and the
 * state's `after` puts it back. A profile is for what only exists at launch: the vault's
 * content, a feature-flag override, onboarding left up, screen capture allowed.
 */
export interface Profile {
  readonly description: string;
  /** Merged over `{ locale: "en" }` into `settings.json`. Dark is the app's default theme. */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** The vault's content (`fixtures/seed-vault.ts`). */
  readonly seed: "demo" | "empty" | "missing";
  /** Add the recording that carries a native cursor track (a take made with the flag on). */
  readonly cursorRecording?: boolean;
  /** Add the recording with two overlapping floating images (`seed-vault.ts`). */
  readonly floatingImages?: boolean;
  /** Add the recordings whose saved edits joined another recording (`seed-vault.ts`). */
  readonly joinedRecordings?: boolean;
  /** Add the recording whose saved edit ends in three slides (`seed-vault.ts`). */
  readonly slideSequence?: boolean;
  /** Add one screenshot taken from “Weekly sync” (`seed-vault.ts`), for the “From this recording” tag. */
  readonly frameCaptures?: boolean;
  /** Make “Weekly sync” three 4 s clips (`seed-vault.ts`), so Add from Library shows clips around the new item. */
  readonly splitWeeklySync?: boolean;
  /** Add “Long sequence”, ten 1.2 s clips (`seed-vault.ts`), so Add from Library's strip shows groups. */
  readonly manyClipsRecording?: boolean;
  /** Add the two webcam recordings the editor's camera panel states open (`seed-vault.ts`). */
  readonly cameraRecordings?: boolean;
  /** Add the screenshot that draws real text (`fixtures/text/`), for the Select text states. */
  readonly textScreenshot?: boolean;
  /** Add the screenshots the Colors panel states open (`fixtures/make-fixtures.ts`). */
  readonly colorsScreenshots?: boolean;
  /** Add the screenshot saved with one locked redaction (`seed-vault.ts`), for the Permanent tag. */
  readonly lockedRedaction?: boolean;
  /** Add the screenshots of the step badge and Redact card states (`seed-vault.ts`). */
  readonly mockShots?: boolean;
  /** Add the P3 swatch sheet and a private copy of “Settings page” (`seed-vault.ts`). */
  readonly inspectShots?: boolean;
  /** Leave an unparseable canvas document beside "Settings page" (`seed-vault.ts`). */
  readonly corruptCanvas?: boolean;
  /** Add transcript files beside four recordings: complete, unresolved, stale, unreadable. */
  readonly transcripts?: boolean;
  /** Seed something "Check and fix files" reports (`seed-vault.ts`). */
  readonly reconcile?: "fixable" | "attention";
  /** Seed three items in Kaipu's Trash (`seed-vault.ts`), with days left for the screen and badge. */
  readonly trash?: boolean;
  readonly favorites?: boolean;
  readonly sweep?: boolean;
  /** Tag the workspace's identity file so the app detects it as a synced folder (Drive xattr). */
  readonly synced?: boolean;
  /** Save two more servers (`fixtures/seed-servers.ts`), with Kaipu Cloud or “Studio” active. */
  readonly servers?: "saved" | "custom-active";
  /** Forced feature flags, passed as `KAIPU_FLAG_OVERRIDES` (ignored by packaged builds). */
  readonly flags?: FlagOverrides;
  readonly env?: Readonly<Record<string, string>>;
  /**
   * `KAIPU_DISABLE_SCREEN_CAPTURE=1` unless false. Only the profile that needs a real take or
   * the capture overlay turns it off; it runs last (spec failure 11).
   */
  readonly disableScreenCapture?: boolean;
  /**
   * `dismiss` (default) closes it with Escape, and the one-time privacy notice that follows;
   * `keep` leaves the first-run takeover up; `notice` closes the takeover and leaves that
   * notice up over the app.
   */
  readonly onboarding?: "dismiss" | "keep" | "notice";
  /** Permissions every state of the profile needs; else they are reported not capturable. */
  readonly requires?: Requires;
  /**
   * Cover the runner's display with the countdown fixture, below the app's windows, so what a
   * take records, the source picker's thumbnails and a screen capture show neutral pixels
   * instead of whatever is on the runner's desktop (spec failure 2).
   */
  readonly neutralBackdrop?: boolean;
  /** Per-state budget in this profile, ms (a real take is slower than a click). */
  readonly stateTimeoutMs?: number;
}

export const PROFILES = {
  onboarding: {
    description:
      "First launch: the onboarding takeover is left up, with the speech model pinned as installed (KAIPU_TRANSCRIPTION=ready) so the flow has no Transcription step.",
    seed: "demo",
    onboarding: "keep",
    env: { KAIPU_TRANSCRIPTION: "ready" },
  },
  "privacy-notice": {
    description: "The takeover closed before its Privacy step: the one-time notice is left up.",
    seed: "demo",
    onboarding: "notice",
  },
  default: {
    description: "The demo workspace, onboarding skipped, screen capture off.",
    seed: "demo",
  },
  empty: {
    description: "A workspace with nothing in it.",
    seed: "empty",
  },
  "reconcile-fixable": {
    description: "The demo workspace plus one file whose name does not match its title.",
    seed: "demo",
    reconcile: "fixable",
  },
  "reconcile-attention": {
    description: "The demo workspace plus one recording whose record cannot be read.",
    seed: "demo",
    reconcile: "attention",
  },
  disconnected: {
    description: "The workspace folder is missing at launch (an unplugged drive).",
    seed: "missing",
  },
  "cursor-flag": {
    description:
      "Flag native-cursor-capture forced on; the vault adds a recording made with it (a native cursor track).",
    seed: "demo",
    cursorRecording: true,
    flags: { "native-cursor-capture": true },
  },
  "timeline-levels-off": {
    description:
      "Flag timeline-levels pinned off (it defaults on for macOS, so the default profile no longer shows the editor without Add from Library there).",
    seed: "demo",
    flags: { "timeline-levels": false },
  },
  "timeline-levels": {
    description:
      "Flag timeline-levels forced on, and the vault adds “Floating images”, a recording whose saved edit holds two overlapping floating images: the Clips rows, the preview layer, the image panel and Add from Library… on each capture in the Captures panel.",
    seed: "demo",
    flags: { "timeline-levels": true },
    floatingImages: true,
  },
  "add-from-library": {
    description:
      "The timeline-levels profile, plus “Weekly sync frame”, a screenshot taken from “Weekly sync” (the “From this recording” tag in Add from Library). A profile of its own, so the Captures panel of “Weekly sync” in the other states does not list it. “Weekly sync” is 12 s of three 4 s clips here, so the placement strip shows clips before, after and around the new item; and “Long sequence”, ten 1.2 s clips, the oldest recording, so the strip folds the far clips into groups.",
    seed: "demo",
    flags: { "timeline-levels": true },
    floatingImages: true,
    frameCaptures: true,
    splitWeeklySync: true,
    manyClipsRecording: true,
  },
  "two-recordings": {
    description:
      "The vault adds “Two recordings” (a saved edit that joined “Checkout bug”, clips alternating A, B, A, with a webcam on the opened one), “Missing recording” (its joined recording is not in the vault) and “Different aspect” (joins the 1:1 “Square recording”, no webcam): the timeline's recording labels, hover outline, missing state and “No camera in this recording” span. A profile of its own, so the Library lists of the other states do not change.",
    seed: "demo",
    joinedRecordings: true,
  },
  "slide-sequence": {
    description:
      "Flag timeline-levels forced on, and the vault adds “Slide sequence”, a recording whose saved edit is one clip followed by three slides: the Clips row with several slides. A profile of its own, so the Library lists of the other states do not change.",
    seed: "demo",
    flags: { "timeline-levels": true },
    slideSequence: true,
  },
  "zoom-filmstrip": {
    description:
      "Flag zoom-filmstrip forced on: the video editor's Clips and Webcam tiles decode a frame of their own time once the timeline is zoomed in.",
    seed: "demo",
    flags: { "zoom-filmstrip": true },
  },
  "image-editor-classic": {
    description:
      "The image editor's classic side: image-canvas, image-inspect and image-text pinned off (image-canvas defaults on for macOS, so the default profile no longer shows the classic editor there).",
    seed: "demo",
    flags: { "image-canvas": false, "image-inspect": false, "image-text": false },
  },
  "image-canvas": {
    description:
      "Flag image-canvas forced on: the image editor's content-box canvas, pan, zoom and export frame.",
    seed: "demo",
    flags: { "image-canvas": true },
  },
  "image-canvas-saved": {
    description:
      "Flag image-canvas forced on, and the vault adds “Saved redaction”, a screenshot saved with one redaction: its Permanent tag. A profile of its own, so the Library picker of the other canvas states still lists the same screenshots.",
    seed: "demo",
    flags: { "image-canvas": true },
    lockedRedaction: true,
  },
  "image-canvas-unreadable": {
    description:
      "Flag image-canvas forced on, and the canvas document beside “Settings page” is corrupt: reopening it opens the flat image.",
    seed: "demo",
    flags: { "image-canvas": true },
    corruptCanvas: true,
  },
  "camera-parts": {
    description:
      "The vault adds “Camera parts” (a camera part and a hidden range) and “Camera size” (a camera size no S, M or L button has) and “Camera long” (20 minutes declared, a 5 s part): the editor's camera panel and Camera lane states.",
    seed: "demo",
    cameraRecordings: true,
  },
  transcription: {
    description: "The Transcription page in Settings and its speech model offer.",
    seed: "demo",
  },
  "transcription-missing": {
    description:
      "Like transcription, with the speech model offer pinned (KAIPU_TRANSCRIPTION=missing, unpackaged builds only): a Mac the engine runs on with no model installed. The offer cannot download or remove anything while it is pinned.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "missing" },
  },
  "transcription-downloading": {
    description:
      "Like transcription, with the speech model offer pinned (KAIPU_TRANSCRIPTION=downloading, unpackaged builds only): the download held at 42%. The offer cannot download or remove anything while it is pinned.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "downloading" },
  },
  "transcription-ready": {
    description:
      "Like transcription, with the speech model offer pinned (KAIPU_TRANSCRIPTION=ready, unpackaged builds only): the model installed. The offer cannot download or remove anything while it is pinned.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "ready" },
  },
  "transcription-failed": {
    description:
      "Like transcription, with the speech model offer pinned (KAIPU_TRANSCRIPTION=failed, unpackaged builds only): a download that failed. The offer cannot download or remove anything while it is pinned.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "failed" },
  },
  "transcription-unavailable": {
    description:
      "Like transcription, with the speech model offer pinned (KAIPU_TRANSCRIPTION=unavailable, unpackaged builds only): an engine that cannot run on this computer. The offer cannot download or remove anything while it is pinned.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "unavailable" },
  },
  "transcription-transcripts": {
    description:
      "Like transcription-ready (model installed, KAIPU_TRANSCRIPTION=ready), and the vault adds a transcript file beside four recordings: “Walkthrough 1” complete, “Release demo” with stretches that were not recognised, “Onboarding flow” out of date, “Team notes” unreadable.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "ready" },
    transcripts: true,
  },
  "transcription-job-running": {
    description:
      "Like transcription-ready, with a job pinned (KAIPU_TRANSCRIPTION=ready,job:running:3/12, unpackaged builds only): the next Transcribe click starts a job that stays at 3 of 12 until it is cancelled. No engine runs and no transcript is written.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "ready,job:running:3/12" },
  },
  "transcription-job-running-transcripts": {
    description:
      "Like transcription-transcripts (a transcript file beside four recordings, the model installed), with a job pinned (KAIPU_TRANSCRIPTION=ready,job:running:3/12, unpackaged builds only): Transcribe again on the out-of-date one starts a job that stays at 3 of 12 until it is cancelled. No engine runs and no transcript is written.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "ready,job:running:3/12" },
    transcripts: true,
  },
  "transcription-job-failed": {
    description:
      "Like transcription-ready, with a job pinned to fail (KAIPU_TRANSCRIPTION=ready,job:failed:engine-failed, unpackaged builds only): the next Transcribe click ends with the engine stopping. No engine runs.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "ready,job:failed:engine-failed" },
  },
  "transcription-job-no-audio": {
    description:
      "Like transcription-ready, with a job pinned to end with the no-audio verdict (KAIPU_TRANSCRIPTION=ready,job:failed:no-audio, unpackaged builds only): the next Transcribe click ends as it does for a video whose audio the engine finds empty. No engine runs.",
    seed: "demo",
    env: { KAIPU_TRANSCRIPTION: "ready,job:failed:no-audio" },
  },
  "image-inspect": {
    description:
      "Flag image-inspect forced on: the image editor's Inspect mode (loupe, live colour, format bar).",
    seed: "demo",
    flags: { "image-inspect": true, "image-canvas": false },
    colorsScreenshots: true,
    inspectShots: true,
  },
  "image-text": {
    description:
      "Flag image-text forced on: the image editor's Select text tool and text recognition.",
    seed: "demo",
    flags: { "image-text": true },
    textScreenshot: true,
  },
  "image-text-canvas": {
    description:
      "Flags image-text and image-canvas forced on: the redact tool's one-click hide of recognized text.",
    seed: "demo",
    flags: { "image-text": true, "image-canvas": true },
    textScreenshot: true,
  },
  "onboarding-transcription-missing": {
    description:
      "The speech model reported missing (KAIPU_TRANSCRIPTION=missing, unpackaged builds only), onboarding left up: the Transcription step's offer.",
    seed: "demo",
    onboarding: "keep",
    env: { KAIPU_TRANSCRIPTION: "missing" },
  },
  "image-text-slow": {
    description:
      "Like image-text, with text recognition held for 60 s (KAIPU_TEXT_RECOGNITION=delay:60000, unpackaged builds only): the pending states.",
    seed: "demo",
    flags: { "image-text": true },
    textScreenshot: true,
    env: { KAIPU_TEXT_RECOGNITION: "delay:60000" },
  },
  "image-text-unavailable": {
    description:
      "Like image-text, with text recognition answering unavailable (KAIPU_TEXT_RECOGNITION=unavailable, unpackaged builds only): a computer that cannot read text.",
    seed: "demo",
    flags: { "image-text": true },
    textScreenshot: true,
    env: { KAIPU_TEXT_RECOGNITION: "unavailable" },
  },
  "image-toolbar": {
    description:
      "Flags image-canvas, image-inspect and image-text forced on together: the image editor's whole toolbar (mode switch, Export frame, Add image, Select text).",
    seed: "demo",
    flags: { "image-canvas": true, "image-inspect": true, "image-text": true },
  },
  "image-mocks": {
    description:
      "Flags image-canvas, image-inspect and image-text forced on, and the vault adds five screenshots of its own (Steps demo, Step selected, Step sizes, Redaction demo, Notice demo): the step badge, Redact card and redaction notice states, each editing its own item. A profile of its own, so the Library picker of the other toolbar states lists the same screenshots.",
    seed: "demo",
    flags: { "image-canvas": true, "image-inspect": true, "image-text": true },
    mockShots: true,
  },
  "cloud-uploads": {
    description:
      "Flag cloud-uploads forced on: the Cloud page's mode picker with Automatic disabled as Coming soon and the Library's cloud surfaces.",
    seed: "demo",
    flags: { "cloud-uploads": true },
  },
  trash: {
    description:
      "The demo workspace plus three items in Kaipu's Trash: two with days left and one close to expiring, for the Trash screen and the rail badge.",
    seed: "demo",
    trash: true,
  },
  favorites: {
    description:
      "The demo workspace with “Release demo” and “Settings page” starred: the favourites chip, the card badge and the item menu toggle.",
    seed: "demo",
    favorites: true,
  },
  servers: {
    description:
      "The demo workspace with two more servers saved, “Studio” (two uploads waiting in its queue) and “Archive”; Kaipu Cloud stays active.",
    seed: "demo",
    servers: "saved",
  },
  "custom-server": {
    description:
      "Like servers, with “Studio” active. Its address never resolves, so the app cannot reach it.",
    seed: "demo",
    servers: "custom-active",
  },
  "library-sweep": {
    description:
      "Flag library-sweep forced on over the demo vault: no capture is older than 30 days, so the Sweep button shows its check at 0 and no nudge appears.",
    seed: "demo",
    flags: { "library-sweep": true },
  },
  "library-sweep-old": {
    description:
      "Flag library-sweep forced on and the vault adds three old captures (past 30 days), so Sweep offers them oldest first and the monthly nudge appears.",
    seed: "demo",
    flags: { "library-sweep": true },
    sweep: true,
  },
  "library-sweep-cloud": {
    description:
      "Flags library-sweep and cloud-uploads forced on with three old captures: signed out, pressing ↑ opens the sign-in sheet.",
    seed: "demo",
    flags: { "library-sweep": true, "cloud-uploads": true },
    sweep: true,
  },
  "trash-synced": {
    description:
      "The demo workspace inside a folder tagged as synced by Google Drive, so the Move to Trash dialog shows its synced-folder warning.",
    seed: "demo",
    synced: true,
  },
  exporting: {
    description:
      "The demo workspace; states here start real exports of its short recording, so the vault ends up holding the copies.",
    seed: "demo",
  },
  recording: {
    description:
      "Screen capture allowed (no KAIPU_DISABLE_SCREEN_CAPTURE): real takes and the capture overlay. Runs last.",
    seed: "demo",
    disableScreenCapture: false,
    requires: { screen: true },
    neutralBackdrop: true,
    stateTimeoutMs: 30_000,
    // A take's countdown is shorter with the minimum the setting allows.
    settings: { recordingCountdownSeconds: 3 },
    flags: { "capture-while-recording": true },
  },
} as const satisfies Record<string, Profile>;

export type ProfileName = keyof typeof PROFILES;

/** Launch order: object order, which keeps `recording` last. */
export const PROFILE_ORDER = Object.keys(PROFILES) as ProfileName[];

export function profileOf(name: ProfileName): Profile {
  return PROFILES[name];
}
