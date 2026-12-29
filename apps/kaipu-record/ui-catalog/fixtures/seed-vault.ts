import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  FIXTURE_FILES,
  FIXTURES_DIR,
  JOINED_CUT_SECONDS,
  type RecordingCut,
} from "./make-fixtures";
import { REDACTION_SOLID_RGB } from "../../src/renderer/src/features/screenshots/annotations/redaction";
import { sha256FileBase64 } from "../../src/main/library/content-hash";
import { paintPng, redactionPng, stepSizesPng } from "./mock-shots";
import {
  buildFixtureTranscript,
  INVALID_TRANSCRIPT_TEXT,
  SEEDED_TRANSCRIPTS,
} from "./seed-transcripts";

/**
 * The neutral workspace every catalog profile opens (spec "Fixtures"): six recordings cut
 * from the countdown, three screenshots, a GIF, three tags, one saved edit session and one
 * recording with a webcam track. Names are generic on purpose: images leave the machine,
 * and a real workspace, person or product name in a fixture would leak with them.
 *
 * `createdAt` is the run's start minus a fixed offset, so "2 hours ago" reads the same in
 * every run (spec failure 10). Asset ids are fixed so a catalog state can navigate to an
 * item before anything is listed.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const WORKSPACE_NAME = "Demo workspace";
export const WORKSPACE_ID = "ui-catalog-demo-workspace";
const DEVICE_ID = "ui-catalog";

/** Fixed ids the catalog navigates by (`/library/:assetId`, `/editor/video/:assetId`). */
export const ASSETS = {
  walkthrough: "c0a1a10c-0000-4000-8000-000000000001",
  teamNotes: "c0a1a10c-0000-4000-8000-000000000002",
  releaseDemo: "c0a1a10c-0000-4000-8000-000000000003",
  onboardingFlow: "c0a1a10c-0000-4000-8000-000000000004",
  bugReport: "c0a1a10c-0000-4000-8000-000000000005",
  weeklySync: "c0a1a10c-0000-4000-8000-000000000006",
  cursorDemo: "c0a1a10c-0000-4000-8000-000000000007",
  lightCopy: "c0a1a10c-0000-4000-8000-000000000008",
  /** Seeded only where `floatingImages` is on: a saved edit with two overlapping floating images. */
  floatingDemo: "c0a1a10c-0000-4000-8000-000000000009",
  /**
   * Seeded only where `joinedRecordings` is on (features/video-editor-timeline): `joinedDemo` is a
   * recording whose saved
   * edit joined `joinedSecond` (clips A, B, A); `joinedMissingDemo` joined a recording that is not
   * in the vault (`JOINED_MISSING_ASSET`).
   */
  joinedDemo: "c0a1a10c-0000-4000-8000-00000000000a",
  joinedSecond: "c0a1a10c-0000-4000-8000-00000000000b",
  joinedMissingDemo: "c0a1a10c-0000-4000-8000-00000000000c",
  /**
   * Also under `joinedRecordings`: `differentAspectDemo` joined `squareSecond`, a 1080x1080
   * recording, so its joined clip is fitted inside the opened recording's 16:9 frame.
   */
  differentAspectDemo: "c0a1a10c-0000-4000-8000-00000000000d",
  squareSecond: "c0a1a10c-0000-4000-8000-00000000000e",
  /** Seeded only where `slideSequence` is on: a saved edit of one clip followed by three slides. */
  slidesDemo: "c0a1a10c-0000-4000-8000-00000000000f",
  /** Seeded only where `cameraRecordings` is on: a webcam recording with a part and a hidden range. */
  cameraParts: "c0a1a10c-0000-4000-8000-000000000010",
  /** Seeded with `cameraParts`: a webcam recording saved at a camera size no S, M or L button has. */
  cameraSize: "c0a1a10c-0000-4000-8000-000000000011",
  /** Seeded with `cameraParts`: a recording that declares 20 minutes, with a 5 s camera part. */
  cameraLong: "c0a1a10c-0000-4000-8000-000000000012",
  /** Seeded only where `manyClipsRecording` is on: a saved edit of ten consecutive 1.2 s clips. */
  longSequence: "c0a1a10c-0000-4000-8000-000000000013",
  settingsShot: "c0a1a10c-0000-4000-8000-000000000101",
  dashboardShot: "c0a1a10c-0000-4000-8000-000000000102",
  dialogShot: "c0a1a10c-0000-4000-8000-000000000103",
  /** Seeded only where `textScreenshot` is on: a screenshot that draws real text. */
  textShot: "c0a1a10c-0000-4000-8000-000000000104",
  /** Seeded only where `lockedRedaction` is on: a screenshot saved with one locked redaction. */
  lockedShot: "c0a1a10c-0000-4000-8000-000000000105",
  /**
   * Seeded only where `mockShots` is on: one screenshot per image-editor mock state that edits
   * its item (autosave writes the document), so no state opens another's edits.
   */
  stepsShot: "c0a1a10c-0000-4000-8000-000000000106",
  stepSelectedShot: "c0a1a10c-0000-4000-8000-000000000107",
  stepSizesShot: "c0a1a10c-0000-4000-8000-000000000108",
  redactionShot: "c0a1a10c-0000-4000-8000-000000000109",
  noticeShot: "c0a1a10c-0000-4000-8000-00000000010a",
  /** Seeded only where `colorsScreenshots` is on: an interface drawing with exact colors. */
  colorsShot: "c0a1a10c-0000-4000-8000-00000000010b",
  /** Seeded with `colorsShot`: a photograph stand-in with thousands of exact colors. */
  photoShot: "c0a1a10c-0000-4000-8000-00000000010c",
  /** Seeded only where `inspectShots` is on: a Display P3 swatch sheet (mock C3). */
  p3Shot: "c0a1a10c-0000-4000-8000-00000000010d",
  /** Seeded only where `inspectShots` is on: a copy of “Settings page” that mock C9 pins on. */
  pinsShot: "c0a1a10c-0000-4000-8000-00000000010e",
  /**
   * Seeded only where `frameCaptures` is on: a screenshot taken from “Weekly sync” (its sidecar
   * carries `sourceVideoAssetId`), for the Add from Library “From this recording” tag.
   */
  weeklyFrame: "c0a1a10c-0000-4000-8000-00000000010f",
  loopGif: "c0a1a10c-0000-4000-8000-000000000201",
  /** Seeded only where `sweep` is on: a recording 120 days old. */
  oldCheckIn: "c0a1a10c-0000-4000-8000-000000000301",
  /** Seeded with `sweep`: a screenshot 400 days old (the oldest card). */
  oldPricing: "c0a1a10c-0000-4000-8000-000000000302",
  /** Seeded with `sweep`: a screenshot 45 days old. */
  oldFlight: "c0a1a10c-0000-4000-8000-000000000303",
} as const;

/** The screenshot with real text (generated by `fixtures/text/make-settings-text.swift`). */
export const TEXT_FIXTURE = path.join(__dirname, "text", "settings-text.png");
const TEXT_SHOT = { stem: "Display settings", title: "Display settings", ago: 3 * HOUR } as const;

/**
 * The screenshot saved with a redaction (mock H4a): its canvas document holds one LOCKED blur over
 * the middle of the image, dated `savedAgo` before the run, so hovering the centre of the canvas
 * shows "Permanent · saved <date>".
 */
export const LOCKED_SHOT = {
  stem: "Saved redaction",
  title: "Saved redaction",
  ago: 5 * HOUR,
  savedAgo: 5 * HOUR,
} as const;

/**
 * The screenshots `mockShots` adds. The settings ones copy the settings fixture; the other two are
 * drawn by `mock-shots.ts` (dark over light for the badge sizes, text-like rows to redact).
 */
export const MOCK_SHOTS = [
  { stem: "Steps demo", assetId: ASSETS.stepsShot, source: "settings", ago: 7 * HOUR },
  { stem: "Step selected", assetId: ASSETS.stepSelectedShot, source: "settings", ago: 8 * HOUR },
  { stem: "Step sizes", assetId: ASSETS.stepSizesShot, source: "sizes", ago: 9 * HOUR },
  { stem: "Redaction demo", assetId: ASSETS.redactionShot, source: "redaction", ago: 10 * HOUR },
  { stem: "Notice demo", assetId: ASSETS.noticeShot, source: "settings", ago: 11 * HOUR },
] as const;

/**
 * The Display P3 swatch sheet the Inspect verify scenarios also use (256 x 64, tagged Display
 * P3; its `.json` says which swatches fall outside sRGB). Copied byte for byte so the colour
 * profile stays in the file.
 */
export const P3_FIXTURE = path.join(
  __dirname,
  "..",
  "..",
  "verify",
  "fixtures",
  "inspect",
  "p3-swatches.png",
);
// 5.5 h, not 5: the Colors panel's "Pricing page" (same profile) is 5 h and ties are unordered.
const P3_SHOT = { stem: "P3 swatches", title: "P3 swatches", ago: 5.5 * HOUR } as const;
const PINS_SHOT = { stem: "Measure page", title: "Measure page", ago: 6 * HOUR } as const;

/**
 * The second workspace a state creates (`workspaces.create`). Main puts its folder next to the
 * default one, which is a throwaway folder in the system temp dir, so the new folder lands
 * in the temp dir itself and outlives the run: the runner removes it (`run.ts`).
 */
export const SECOND_WORKSPACE = {
  name: "Client work",
  folder: "Kaipu Record — Client work",
} as const;

/**
 * The vault item ids (a bare file stem) the catalog passes to preload methods that take one
 * (`markOpenedInEditor`, `copyScreenshotById`).
 */
export const ITEM_IDS = {
  settingsShot: "Settings page",
  dialogShot: "Error dialog",
  textShot: TEXT_SHOT.stem,
  colorsShot: "Pricing page",
  photoShot: "Landscape photo",
  p3Shot: P3_SHOT.stem,
  pinsShot: PINS_SHOT.stem,
  weeklyFrame: "Weekly sync frame",
  walkthrough: "Walkthrough 1",
  teamNotes: "Team notes",
  bugReport: "Bug report",
  weeklySync: "Weekly sync",
  onboardingFlow: "Onboarding flow",
  releaseDemo: "Release demo",
} as const;

const TAGS = [
  { id: "c0a1a10c-0000-4000-8000-0000000000a1", name: "Demo", color: "lagoon" },
  { id: "c0a1a10c-0000-4000-8000-0000000000a2", name: "Internal", color: "amber" },
  { id: "c0a1a10c-0000-4000-8000-0000000000a3", name: "Release", color: "iris" },
] as const;
type TagName = (typeof TAGS)[number]["name"];

interface RecordingFixture {
  stem: string;
  assetId: string;
  title: string;
  cut: RecordingCut;
  /**
   * The length the sidecar and the saved edit declare, when it is longer than the media file
   * (a long recording: under a pixel per second on the timeline at fit zoom). The media is still the `cut`; the editor sizes
   * its lanes from the declared length.
   */
  declaredSeconds?: number;
  ago: number;
  tags?: TagName[];
  /** A saved edit session (a zoom and a muted range): the "edited" look in the library. */
  edited?: boolean;
  /** A webcam track (features/webcam): the editor's camera lane has content. */
  webcam?: boolean;
  /** A native cursor track: what a take recorded with `native-cursor-capture` on carries. */
  cursorTrack?: boolean;
  /** A saved edit with two overlapping floating images (features/video-editor-timeline):
   * `FLOATING_IMAGES`. */
  floating?: boolean;
  /** A saved edit of one clip followed by three slides (NIW2-817): `slideScene`. */
  slides?: boolean;
  /** A saved edit of these clips, in source seconds, one after the other: `clipsScene`. */
  clips?: readonly (readonly [number, number])[];
  /** A saved version 2 edit that joined another recording (features/video-editor-timeline):
   * `joinedScene`. */
  joined?: JoinedKind;
  /** The media is `FIXTURE_FILES.joinedCut` (blue, a "B"), not a cut of the opened countdown. */
  joinedVideo?: boolean;
  /** The media is `FIXTURE_FILES.joinedSquareCut` (1080x1080) and the capture is 1080x1080. */
  square?: boolean;
  /**
   * A saved edit session with nothing but a webcam layer (the camera panel's states): `size` is
   * the whole-video camera size, `segments` are camera parts and hidden ranges in source seconds.
   * Needs `webcam`.
   */
  cameraScene?: { size: number; segments: readonly Record<string, unknown>[] };
  /** An export: the asset it was made from. */
  derivedFrom?: string;
  /** An export: the preset it was made with (the sidecar's `exportPreset`). */
  exportPreset?: string;
}

const RECORDINGS: readonly RecordingFixture[] = [
  {
    stem: "Walkthrough 1",
    assetId: ASSETS.walkthrough,
    title: "Walkthrough 1",
    cut: 12,
    ago: 2 * HOUR,
    tags: ["Demo"],
  },
  {
    stem: "Team notes",
    assetId: ASSETS.teamNotes,
    title: "Team notes",
    cut: 9,
    ago: DAY,
    tags: ["Internal"],
    edited: true,
  },
  {
    stem: "Release demo",
    assetId: ASSETS.releaseDemo,
    title: "Release demo",
    cut: 7,
    ago: 3 * DAY,
    tags: ["Release", "Demo"],
    webcam: true,
  },
  {
    stem: "Onboarding flow",
    assetId: ASSETS.onboardingFlow,
    title: "Onboarding flow",
    cut: 5,
    ago: 5 * DAY,
  },
  { stem: "Bug report", assetId: ASSETS.bugReport, title: "Bug report", cut: 4, ago: 8 * DAY },
  { stem: "Weekly sync", assetId: ASSETS.weeklySync, title: "Weekly sync", cut: 3, ago: 14 * DAY },
  // A copy of “Walkthrough 1”, with its own copy (the GIF): both "copies" panels have content.
  {
    stem: "Walkthrough 1 (light)",
    assetId: ASSETS.lightCopy,
    title: "Walkthrough 1 (light)",
    cut: 12,
    ago: 90 * 60_000,
    derivedFrom: ASSETS.walkthrough,
    exportPreset: "light",
  },
];

/**
 * Seeded only where `manyClipsRecording` is on: the same 12 s media as the other cuts, with a
 * saved edit of ten 1.2 s clips (0–1.2, 1.2–2.4 … 10.8–12 source seconds). Add from Library
 * condenses a sequence this long into groups. The oldest recording, so the Library lists the
 * other states open keep their first rows.
 */
export const LONG_SEQUENCE_CLIPS: readonly (readonly [number, number])[] = Array.from(
  { length: 10 },
  (_, i) => [(i * 12) / 10, ((i + 1) * 12) / 10] as const,
);
const LONG_SEQUENCE_RECORDING: RecordingFixture = {
  stem: "Long sequence",
  assetId: ASSETS.longSequence,
  title: "Long sequence",
  cut: 12,
  ago: 15 * DAY,
  clips: LONG_SEQUENCE_CLIPS,
};

/** Seeded only where the cursor flag is on: it stands for a take recorded with it. */
const CURSOR_RECORDING: RecordingFixture = {
  stem: "Cursor demo",
  assetId: ASSETS.cursorDemo,
  title: "Cursor demo",
  cut: 9,
  ago: 30 * 60_000,
  cursorTrack: true,
};

/** What a joined recording's saved edit points at: a recording in the vault, or one that is gone. */
export type JoinedKind = "present" | "missing" | "square";

/** The Library asset id `joinedMissingDemo` joined: nothing in the vault has it. */
export const JOINED_MISSING_ASSET = "c0a1a10c-0000-4000-8000-0000000000ff";

/** Where a joined recording sits on the source axis (`nextOffset` after a 12 s opened one). */
export const JOINED_OFFSET = 3600;

/**
 * The saved scene of a recording that joined a second one (features/video-editor-timeline): its
 * clips alternate A (the
 * opened recording, seconds 0 to 5), B (the whole joined recording, on its own range from
 * `JOINED_OFFSET`) and A again (from 5 s to the end). `present` joins “Checkout bug” (7 s);
 * `missing` joins a recording that is not in the vault; `square` joins “Square recording”
 * (1080x1080). Saved as version 2 by the caller.
 */
export function joinedScene(kind: JoinedKind, openedSeconds: number): unknown {
  const joinedSeconds = kind === "missing" ? 6 : JOINED_SECOND.cut;
  const joined = {
    present: { id: "join-b", assetId: ASSETS.joinedSecond, title: JOINED_SECOND.title },
    missing: { id: "join-gone", assetId: JOINED_MISSING_ASSET, title: "Old standup" },
    square: { id: "join-sq", assetId: ASSETS.squareSecond, title: SQUARE_SECOND.title },
  }[kind];
  const source = {
    ...joined,
    offset: JOINED_OFFSET,
    durationSeconds: joinedSeconds,
    width: kind === "square" ? 1080 : 1920,
    height: 1080,
  };
  const cutAt = Math.min(5, openedSeconds - 1);
  return {
    items: [
      { id: "clip-a1", kind: "clip", sourceStart: 0, sourceEnd: cutAt },
      {
        id: "clip-b",
        kind: "clip",
        sourceStart: source.offset,
        sourceEnd: source.offset + joinedSeconds,
      },
      { id: "clip-a2", kind: "clip", sourceStart: cutAt, sourceEnd: openedSeconds },
    ],
    overlays: [],
    zoomSegments: [],
    redactions: [],
    zoomSensitivity: 55,
    audioMuted: false,
    mutedRanges: [],
    webcam: null,
    sources: [source],
  };
}

/** Seeded with `JOINED_RECORDINGS`: the recording the first one joins (no webcam). */
const JOINED_SECOND: RecordingFixture = {
  stem: "Checkout bug",
  assetId: ASSETS.joinedSecond,
  title: "Checkout bug",
  cut: JOINED_CUT_SECONDS,
  joinedVideo: true,
  ago: 15 * 60_000,
};

/** Seeded with `JOINED_RECORDINGS`: the 1:1 recording “Different aspect” joins. */
const SQUARE_SECOND: RecordingFixture = {
  stem: "Square recording",
  assetId: ASSETS.squareSecond,
  title: "Square recording",
  cut: JOINED_CUT_SECONDS,
  square: true,
  ago: 14 * 60_000,
};

/**
 * Seeded only where `joinedRecordings` is on. “Two recordings” and “Missing recording” open with
 * a webcam, so the Webcam track exists there; “Different aspect” opens without one and reads
 * “No camera in this recording”.
 */
const JOINED_RECORDINGS: readonly RecordingFixture[] = [
  {
    stem: "Two recordings",
    assetId: ASSETS.joinedDemo,
    title: "Two recordings",
    cut: 12,
    ago: 18 * 60_000,
    webcam: true,
    joined: "present",
  },
  {
    stem: "Missing recording",
    assetId: ASSETS.joinedMissingDemo,
    title: "Missing recording",
    cut: 9,
    ago: 17 * 60_000,
    webcam: true,
    joined: "missing",
  },
  {
    stem: "Different aspect",
    assetId: ASSETS.differentAspectDemo,
    title: "Different aspect",
    cut: 12,
    ago: 16 * 60_000,
    joined: "square",
  },
  JOINED_SECOND,
  SQUARE_SECOND,
];

/** Seeded only where `floatingImages` is on: a recording whose saved edit floats two images. */
const FLOATING_RECORDING: RecordingFixture = {
  stem: "Floating images",
  assetId: ASSETS.floatingDemo,
  title: "Floating images",
  cut: 9,
  ago: 20 * 60_000,
  floating: true,
};

/**
 * The two images of `FLOATING_RECORDING`, overlapping for their first 5 s: `back` is a wide
 * image filling the picture from 0 s for 6 s; `front` is a square one in the bottom-right corner
 * from 0 s for 5 s. Both start at once, with no fade in, so the very first frame shows both. Asset ids are fixed so the saved scene can refer to them.
 */
export const FLOATING_IMAGES = {
  back: {
    id: "float-back",
    assetId: "c0a1a10c-0000-4000-8000-000000000401",
    width: 1600,
    height: 900,
  },
  front: {
    id: "float-front",
    assetId: "c0a1a10c-0000-4000-8000-000000000402",
    width: 800,
    height: 800,
  },
} as const;

/** The saved scene of `FLOATING_RECORDING`: one clip, two floating images, nothing else. */
export function floatingScene(seconds: number): unknown {
  const { back, front } = FLOATING_IMAGES;
  return {
    items: [{ id: "clip-1", kind: "clip", sourceStart: 0, sourceEnd: seconds }],
    overlays: [],
    zoomSegments: [],
    redactions: [],
    zoomSensitivity: 55,
    audioMuted: false,
    mutedRanges: [],
    webcam: null,
    media: [
      {
        id: back.id,
        kind: "image",
        assetId: back.assetId,
        naturalWidth: back.width,
        naturalHeight: back.height,
        anchor: { kind: "source", time: 0 },
        duration: 6,
        box: { x: 0.5, y: 0.5, width: 1 },
        z: 0,
        fadeInMs: 0,
        fadeOutMs: 200,
      },
      {
        id: front.id,
        kind: "image",
        assetId: front.assetId,
        naturalWidth: front.width,
        naturalHeight: front.height,
        anchor: { kind: "source", time: 0 },
        duration: 5,
        box: { x: 0.78, y: 0.7, width: 0.3 },
        z: 1,
        fadeInMs: 0,
        fadeOutMs: 200,
      },
    ],
  };
}

/** Seeded only where `slideSequence` is on: a recording whose saved edit ends in three slides. */
const SLIDES_RECORDING: RecordingFixture = {
  stem: "Slide sequence",
  assetId: ASSETS.slidesDemo,
  title: "Slide sequence",
  cut: 9,
  ago: 19 * 60_000,
  slides: true,
};

/** The three slides of `SLIDES_RECORDING`, one distinct colour each. Asset ids are fixed so the saved scene can refer to them. */
export const SLIDE_IMAGES = [
  { id: "slide-1", assetId: "c0a1a10c-0000-4000-8000-000000000501", color: [40, 90, 160] },
  { id: "slide-2", assetId: "c0a1a10c-0000-4000-8000-000000000502", color: [220, 120, 40] },
  { id: "slide-3", assetId: "c0a1a10c-0000-4000-8000-000000000503", color: [60, 150, 90] },
] as const;

const SLIDE_WIDTH = 1600;
const SLIDE_HEIGHT = 900;

/** The saved scene of `SLIDES_RECORDING`: the whole recording as one clip, then three 3 s slides. */
export function slideScene(seconds: number): unknown {
  return {
    items: [
      { id: "clip-1", kind: "clip", sourceStart: 0, sourceEnd: seconds },
      ...SLIDE_IMAGES.map((slide) => ({
        id: slide.id,
        kind: "slide",
        assetId: slide.assetId,
        duration: 3,
        naturalWidth: SLIDE_WIDTH,
        naturalHeight: SLIDE_HEIGHT,
      })),
    ],
    overlays: [],
    zoomSegments: [],
    redactions: [],
    zoomSensitivity: 55,
    audioMuted: false,
    mutedRanges: [],
    webcam: null,
  };
}
/** The saved scene of a recording cut into `clips` (source seconds, in order): no slides. */
export function clipsScene(clips: readonly (readonly [number, number])[]): unknown {
  return {
    items: clips.map(([sourceStart, sourceEnd], index) => ({
      id: `clip-${index + 1}`,
      kind: "clip",
      sourceStart,
      sourceEnd,
    })),
    overlays: [],
    zoomSegments: [],
    redactions: [],
    zoomSensitivity: 55,
    audioMuted: false,
    mutedRanges: [],
    webcam: null,
  };
}
/** Seeded only where `cameraRecordings` is on: the recordings the camera panel's states open. */
const CAMERA_RECORDINGS: readonly RecordingFixture[] = [
  {
    // A part (2 s to 6 s, up in the top right, sliding in) and a hidden range (8 s to 10 s).
    stem: "Camera parts",
    assetId: ASSETS.cameraParts,
    title: "Camera parts",
    cut: 12,
    ago: 20 * 60_000,
    webcam: true,
    cameraScene: {
      size: 0.22,
      segments: [
        {
          id: "part-1",
          start: 2,
          end: 6,
          mode: "override",
          layout: { position: { x: 0.88, y: 0.18 } },
          transition: { kind: "slide", ms: 700, easing: "ease-in-out" },
        },
        { id: "hidden-1", start: 8, end: 10, mode: "hidden" },
      ],
    },
  },
  {
    // The camera size is 0.27: between S (0.15) and M (0.22) and L (0.33), so no button is pressed.
    stem: "Camera size",
    assetId: ASSETS.cameraSize,
    title: "Camera size",
    cut: 9,
    ago: 25 * 60_000,
    webcam: true,
    cameraScene: { size: 0.27, segments: [] },
  },
  {
    // Declares 20 minutes, so at fit zoom a 1000 px lane gives a second under a pixel: the
    // part (2 s to 7 s) is about 4 px wide, narrower than its glyph and its 10 px handle limit.
    stem: "Camera long",
    assetId: ASSETS.cameraLong,
    title: "Camera long",
    cut: 12,
    declaredSeconds: 1200,
    ago: 27 * 60_000,
    webcam: true,
    cameraScene: {
      size: 0.22,
      segments: [
        {
          id: "part-1",
          start: 2,
          end: 7,
          mode: "override",
          layout: { position: { x: 0.88, y: 0.18 } },
          transition: { kind: "slide", ms: 700, easing: "ease-in-out" },
        },
      ],
    },
  },
];

const SCREENSHOTS = [
  {
    stem: "Settings page",
    assetId: ASSETS.settingsShot,
    title: "Settings page",
    file: 0,
    ago: 4 * HOUR,
  },
  {
    stem: "Dashboard draft",
    assetId: ASSETS.dashboardShot,
    title: "Dashboard draft",
    file: 1,
    ago: 2 * DAY,
    tags: ["Internal"] as TagName[],
  },
  {
    stem: "Error dialog",
    assetId: ASSETS.dialogShot,
    title: "Error dialog",
    file: 2,
    ago: 6 * DAY,
  },
] as const;

export interface SeedOptions {
  /** The run's start; every `createdAt` is this minus a fixed offset. */
  now: number;
  /**
   * Which items: `demo` (the full set), `empty` (only the workspace identity), `missing` (no
   * folder at all: the workspace reads as not connected, like an unplugged drive).
   */
  content: "demo" | "empty" | "missing";
  /** Add the native-cursor recording (profiles with the cursor flag on). */
  cursorRecording?: boolean;
  /** Add the recording with two overlapping floating images (profiles with `timeline-levels`). */
  floatingImages?: boolean;
  /** Add the recordings whose saved edits joined another one (`JOINED_RECORDINGS`). */
  joinedRecordings?: boolean;
  /** Add the recording whose saved edit ends in three slides (`SLIDES_RECORDING`). */
  slideSequence?: boolean;
  /**
   * Make “Weekly sync” 12 s long with a saved edit of three 4 s clips (0–4, 4–8, 8–12 source
   * seconds). Only the `add-from-library` profile turns it on: the modal's placement strip and
   * menu thumbnails then show clips before, after and around the new item. No other profile's
   * vault changes.
   */
  splitWeeklySync?: boolean;
  /**
   * Add “Long sequence”, a 12 s recording whose saved edit is ten 1.2 s clips
   * (`LONG_SEQUENCE_CLIPS`): Add from Library's strip then folds the far clips into groups. Only
   * the `add-from-library` profile turns it on; it is the oldest recording, so the first rows of
   * that profile's Library list stay as they were.
   */
  manyClipsRecording?: boolean;
  /**
   * Add one screenshot taken from “Weekly sync” (`sourceVideoAssetId` in its sidecar). Only the
   * `add-from-library` profile turns it on: “Weekly sync”'s Captures panel lists it too, so the
   * other states' Captures shots stay as they were.
   */
  frameCaptures?: boolean;
  /** Add the webcam recordings the editor's camera panel and lane states open. */
  cameraRecordings?: boolean;
  /** Add the screenshot that draws real text (profiles that exercise text recognition). */
  textScreenshot?: boolean;
  /** Add the two screenshots the Colors panel states open (profiles that exercise it). */
  colorsScreenshots?: boolean;
  /**
   * Add the screenshot saved with one locked redaction (`LOCKED_SHOT`), for the image editor's
   * "Permanent" tag. Only the profile that needs it turns it on, so no other state's vault changes.
   */
  lockedRedaction?: boolean;
  /**
   * Add `MOCK_SHOTS`, the screenshots of the image editor's step badge and Redact card states.
   * Only the profile that needs them turns it on, so no other state's vault changes.
   */
  mockShots?: boolean;
  /** Add the P3 swatch sheet and a private copy of “Settings page” (Inspect states C3 and C9). */
  inspectShots?: boolean;
  /**
   * Leave a canvas document that cannot be parsed beside "Settings page" (the image editor's
   * reopen then opens the flat image and says so).
   */
  corruptCanvas?: boolean;
  /**
   * Add a transcript file beside four recordings (`seed-transcripts.ts`): complete, with
   * unresolved stretches, out of date, and unreadable. Only the profile that shows transcripts
   * turns it on, so no other state's Library or editor changes.
   */
  transcripts?: boolean;
  /**
   * Make "Check and fix files" find something: `fixable`, a recording whose file name does
   * not match its title; `attention`, a recording whose record cannot be read.
   */
  reconcile?: "fixable" | "attention";
  trash?: boolean;
  favorites?: boolean;
  /** Add three old captures (past 30, 45 and 400 days) for the Sweep catalog states. */
  sweep?: boolean;
  synced?: boolean;
  fixturesDir?: string;
}

/** Seeded only where `sweep` is on: a recording 120 days old, the middle card. */
const SWEEP_OLD_RECORDING: RecordingFixture = {
  stem: "Quarterly check-in",
  assetId: ASSETS.oldCheckIn,
  title: "Quarterly check-in",
  cut: 5,
  ago: 120 * DAY,
  tags: ["Internal"],
};

const SWEEP_OLD_SHOTS = [
  {
    stem: "Old pricing table",
    assetId: ASSETS.oldPricing,
    title: "Old pricing table",
    file: 1,
    ago: 400 * DAY,
  },
  {
    stem: "Flight confirmation",
    assetId: ASSETS.oldFlight,
    title: "Flight confirmation",
    file: 2,
    ago: 45 * DAY,
  },
] as const;

function tagIdsOf(names: readonly TagName[] = []): { tagIds?: string[]; tagNames?: string[] } {
  if (names.length === 0) return {};
  const tags = names.map((name) => TAGS.find((t) => t.name === name)!);
  return { tagIds: tags.map((t) => t.id), tagNames: tags.map((t) => t.name) };
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** A cursor that circles the centre of the display, with two clicks: a visible drawn cursor. */
function cursorTrackJson(seconds: number): unknown {
  const t: number[] = [];
  const x: number[] = [];
  const y: number[] = [];
  for (let ms = 0; ms <= seconds * 1000; ms += 50) {
    const angle = (ms / 4000) * 2 * Math.PI;
    t.push(ms);
    x.push(Number((0.5 + 0.18 * Math.cos(angle)).toFixed(4)));
    y.push(Number((0.5 + 0.22 * Math.sin(angle)).toFixed(4)));
  }
  return {
    version: 1,
    display: { id: "1", width: 1920, height: 1080, scaleFactor: 1 },
    anchor: "exact",
    clicksAvailable: true,
    t,
    x,
    y,
    clicks: [
      { t: 2000, x: 0.68, y: 0.5, button: 0 },
      { t: 6000, x: 0.32, y: 0.5, button: 0 },
    ],
  };
}

/** A PNG's pixel size, from its IHDR chunk (bytes 16 to 24). */
function pngSize(file: Buffer): { width: number; height: number } {
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

/**
 * Writes `LOCKED_SHOT`: the flat PNG, its sidecar, and a version 2 canvas document
 * (features/image-editor-canvas) with the base asset and one locked SOLID redaction over the middle
 * half of the image. The PNG is the baked result a real save leaves: a grey window-like image whose
 * redacted region is the solid fill, so the "Permanent" tag sits beside an area that really is
 * gone. The document is written by hand, in world px, and pinned by
 * `seed-locked-redaction.test.ts`, which parses it with the editor's own reader.
 */
export async function seedLockedRedactionShot(
  vaultDir: string,
  meta: string,
  fixtures: string,
  now: number,
): Promise<void> {
  // The window fixture gives the size; the pixels are drawn here, with the redaction baked in.
  const { width, height } = pngSize(await readFile(path.join(fixtures, FIXTURE_FILES.screens[3])));
  const region = {
    x: Math.round(width / 4),
    y: Math.round(height / 4),
    w: Math.round(width / 2),
    h: Math.round(height / 2),
  };
  const png = paintPng(
    width,
    height,
    [70, 72, 80],
    [
      [0, 0, width, Math.round(height / 12), [52, 54, 60]],
      [region.x, region.y, region.w, region.h, REDACTION_SOLID_RGB],
    ],
  );
  await writeFile(path.join(vaultDir, `${LOCKED_SHOT.stem}.png`), png);
  await writeJson(path.join(meta, `${LOCKED_SHOT.stem}.json`), {
    sidecarVersion: 2,
    assetId: ASSETS.lockedShot,
    title: LOCKED_SHOT.title,
    createdAt: now - LOCKED_SHOT.ago,
  });
  const assets = path.join(meta, `${LOCKED_SHOT.stem}.assets`);
  await mkdir(assets, { recursive: true });
  await writeFile(path.join(assets, "base.png"), png);
  await writeJson(path.join(meta, `${LOCKED_SHOT.stem}.canvas.json`), {
    schemaVersion: 2,
    items: [
      {
        id: "image-base",
        kind: "image",
        assetId: "base",
        x: 0,
        y: 0,
        w: width,
        h: height,
        pixelWidth: width,
        pixelHeight: height,
      },
      {
        id: "a1",
        kind: "blur",
        ...region,
        style: "solid",
        locked: true,
        lockedAt: now - LOCKED_SHOT.savedAgo,
      },
    ],
    frame: { bg: "none", padding: 0, radius: 0, shadow: 0 },
  });
}

async function seedRecording(
  vaultDir: string,
  meta: string,
  fixtures: string,
  now: number,
  item: RecordingFixture,
): Promise<void> {
  const media = path.join(vaultDir, `${item.stem}.mp4`);
  const video = item.square
    ? FIXTURE_FILES.joinedSquareCut
    : item.joinedVideo
      ? FIXTURE_FILES.joinedCut
      : FIXTURE_FILES.cut(item.cut);
  await copyFile(path.join(fixtures, video), media);
  await copyFile(path.join(fixtures, FIXTURE_FILES.thumbnail), path.join(meta, `${item.stem}.jpg`));
  const createdAt = now - item.ago;
  await writeJson(path.join(meta, `${item.stem}.json`), {
    sidecarVersion: 2,
    assetId: item.assetId,
    title: item.title,
    durationSeconds: item.declaredSeconds ?? item.cut,
    createdAt,
    ...(item.derivedFrom ? { derivedFromAssetId: item.derivedFrom } : {}),
    ...(item.exportPreset ? { exportPreset: item.exportPreset } : {}),
    ...tagIdsOf(item.tags),
    capture: {
      mode: "screen",
      cursorPixels: item.cursorTrack ? "excluded" : "embedded",
      width: item.square ? 1080 : 1920,
      height: 1080,
      ratio: null,
    },
    ...(item.webcam
      ? {
          webcam: {
            // Real takes start the webcam 62-150 ms after the screen (measured 2026-11-16); 0 hid
            // the NIW2-845 bug (no bubble at 0:00) from the catalog.
            startOffsetMs: 120,
            offsetQuality: "exact",
            width: 640,
            height: 480,
            fps: 30,
          },
        }
      : {}),
  });
  if (item.webcam) {
    await copyFile(
      path.join(fixtures, FIXTURE_FILES.webcam),
      path.join(meta, `${item.stem}.webcam.mp4`),
    );
  }
  if (item.cursorTrack) {
    await writeJson(path.join(meta, `${item.stem}.cursor.json`), cursorTrackJson(item.cut));
  }
  if (item.floating) {
    const { back, front } = FLOATING_IMAGES;
    const assets = path.join(meta, `${item.stem}.assets`);
    await mkdir(assets, { recursive: true });
    await writeFile(
      path.join(assets, `${back.assetId}.png`),
      paintPng(
        back.width,
        back.height,
        [40, 90, 160],
        [
          [0, 0, back.width, 120, [30, 60, 110]],
          [160, 300, 1280, 90, [90, 140, 210]],
          [160, 450, 900, 90, [90, 140, 210]],
        ],
      ),
    );
    await writeFile(
      path.join(assets, `${front.assetId}.png`),
      paintPng(
        front.width,
        front.height,
        [220, 120, 40],
        [
          [80, 80, 640, 120, [250, 190, 120]],
          [80, 300, 640, 420, [180, 90, 20]],
        ],
      ),
    );
    await writeJson(path.join(meta, `${item.stem}.edit.json`), {
      version: 1,
      scene: floatingScene(item.cut),
    });
    const source = await stat(media);
    await writeJson(path.join(meta, `${item.stem}.edit.meta.json`), {
      sourceSizeBytes: source.size,
      sourceMtimeMs: source.mtimeMs,
      assetIds: [back.assetId, front.assetId],
      savedAt: createdAt + HOUR,
      exportedSavedAt: null,
    });
  }
  if (item.slides) {
    const assets = path.join(meta, `${item.stem}.assets`);
    await mkdir(assets, { recursive: true });
    for (const slide of SLIDE_IMAGES) {
      await writeFile(
        path.join(assets, `${slide.assetId}.png`),
        paintPng(
          SLIDE_WIDTH,
          SLIDE_HEIGHT,
          [...slide.color],
          [
            [0, 0, SLIDE_WIDTH, 120, [30, 40, 60]],
            [160, 300, 1280, 90, [235, 235, 235]],
            [160, 450, 900, 90, [235, 235, 235]],
          ],
        ),
      );
    }
    await writeJson(path.join(meta, `${item.stem}.edit.json`), {
      version: 1,
      scene: slideScene(item.cut),
    });
    const source = await stat(media);
    await writeJson(path.join(meta, `${item.stem}.edit.meta.json`), {
      sourceSizeBytes: source.size,
      sourceMtimeMs: source.mtimeMs,
      assetIds: SLIDE_IMAGES.map((slide) => slide.assetId),
      savedAt: createdAt + HOUR,
      exportedSavedAt: null,
    });
  }
  if (item.clips) {
    await writeJson(path.join(meta, `${item.stem}.edit.json`), {
      version: 1,
      scene: clipsScene(item.clips),
    });
    const source = await stat(media);
    await writeJson(path.join(meta, `${item.stem}.edit.meta.json`), {
      sourceSizeBytes: source.size,
      sourceMtimeMs: source.mtimeMs,
      assetIds: [],
      savedAt: createdAt + HOUR,
      exportedSavedAt: null,
    });
  }
  if (item.joined) {
    await writeJson(path.join(meta, `${item.stem}.edit.json`), {
      version: 2,
      scene: joinedScene(item.joined, item.cut),
    });
    const source = await stat(media);
    await writeJson(path.join(meta, `${item.stem}.edit.meta.json`), {
      sourceSizeBytes: source.size,
      sourceMtimeMs: source.mtimeMs,
      assetIds: [],
      savedAt: createdAt + HOUR,
      exportedSavedAt: null,
    });
  }
  if (item.edited) {
    const savedAt = createdAt + HOUR;
    await writeJson(path.join(meta, `${item.stem}.edit.json`), {
      version: 1,
      scene: {
        items: [{ id: "clip-1", kind: "clip", sourceStart: 0, sourceEnd: item.cut }],
        // A box over the first six seconds and a blur from 1 s to 4 s: the editor's annotation
        // and privacy lanes have content to select.
        overlays: [
          {
            id: "box-1",
            kind: "box",
            start: 0.5,
            end: 6,
            color: "#ff3b6b",
            x: 0.12,
            y: 0.18,
            w: 0.3,
            h: 0.22,
            stroke: 3,
            seed: 7,
          },
        ],
        zoomSegments: [
          {
            id: "zoom-1",
            start: 2,
            end: 5,
            scale: 2,
            smoothing: 70,
            mode: "fixed",
            origin: "manual",
            trigger: null,
            anchor: { x: 0.5, y: 0.5 },
          },
        ],
        redactions: [
          {
            id: "blur-1",
            kind: "blur",
            start: 1,
            end: 4,
            rect: { x: 0.55, y: 0.55, w: 0.3, h: 0.2 },
            intensity: 70,
            style: "gaussian",
          },
        ],
        zoomSensitivity: 55,
        audioMuted: false,
        mutedRanges: [{ id: "mute-1", sourceStart: 6, sourceEnd: 7.5 }],
        webcam: null,
      },
    });
    await writeEditMeta(meta, media, item.stem, savedAt);
  }
  if (item.cameraScene) {
    await writeJson(path.join(meta, `${item.stem}.edit.json`), {
      version: 1,
      scene: {
        items: [
          {
            id: "clip-1",
            kind: "clip",
            sourceStart: 0,
            sourceEnd: item.declaredSeconds ?? item.cut,
          },
        ],
        overlays: [],
        zoomSegments: [],
        redactions: [],
        zoomSensitivity: 55,
        audioMuted: false,
        mutedRanges: [],
        webcam: {
          layout: {
            shape: "circle",
            size: item.cameraScene.size,
            cornerRadius: 0.18,
            position: { x: 0.12, y: 0.82 },
            mirrored: true,
            framing: { zoom: 1, x: 0, y: 0 },
            scaleDuringZoom: 0.7,
            shadow: true,
          },
          segments: item.cameraScene.segments,
        },
      },
    });
    await writeEditMeta(meta, media, item.stem, createdAt + HOUR);
  }
}

/** The sidecar next to a saved edit session: it says the session matches the media on disk. */
async function writeEditMeta(
  meta: string,
  media: string,
  stem: string,
  savedAt: number,
): Promise<void> {
  const source = await stat(media);
  await writeJson(path.join(meta, `${stem}.edit.meta.json`), {
    sourceSizeBytes: source.size,
    sourceMtimeMs: source.mtimeMs,
    assetIds: [],
    savedAt,
    exportedSavedAt: null,
  });
}

/** The transcript files of `SEEDED_TRANSCRIPTS`, beside the recordings `seedRecording` wrote. */
export async function seedTranscripts(vaultDir: string, meta: string): Promise<void> {
  for (const { stem, kind } of SEEDED_TRANSCRIPTS) {
    const target = path.join(meta, `${stem}.transcript.json`);
    if (kind === "invalid") {
      await writeFile(target, INVALID_TRANSCRIPT_TEXT);
      continue;
    }
    const recording = RECORDINGS.find((r) => r.stem === stem);
    if (!recording) throw new Error(`seedTranscripts: no recording "${stem}"`);
    const mediaHash = await sha256FileBase64(path.join(vaultDir, `${stem}.mp4`));
    const doc = buildFixtureTranscript({
      kind,
      durationMs: recording.cut * 1000,
      contentHash: mediaHash,
    });
    await writeFile(target, `${JSON.stringify(doc)}\n`);
    if (kind === "stale") {
      // The panel re-transcribes an out-of-date transcript by itself, once per media content,
      // and records that against the media's hash in the sidecar. Naming the hash here says
      // "already tried", so the stale look stays idle while its screenshot is taken.
      const sidecarPath = path.join(meta, `${stem}.json`);
      const sidecar = JSON.parse(await readFile(sidecarPath, "utf8")) as Record<string, unknown>;
      await writeJson(sidecarPath, { ...sidecar, autoRetranscribedSha256: mediaHash });
    }
  }
}

const GOOGLE_DRIVE_ITEM_XATTR = "com.google.drivefs.item-id#S";

function markSyncedWorkspace(identityPath: string): void {
  if (process.platform !== "darwin") return;
  execFileSync("/usr/bin/xattr", ["-w", GOOGLE_DRIVE_ITEM_XATTR, "1", identityPath]);
}

export interface TrashSeedEntry {
  entryId: string;
  originalId: string;
  assetId: string;
  title: string;
  mediaKind: "recording" | "screenshot" | "gif";
  trashedAgoMs: number;
  mediaSource: string;
  mediaRel: string;
  thumbnailSource?: string;
  sidecar: Record<string, unknown>;
  /** The item also has a cloud copy (card shows when it is deleted). */
  cloud?: boolean;
}

export const TRASH_SEED = {
  recording: {
    entryId: "7a1c0a00-0000-4000-8000-000000000001",
    assetId: "7a1c0a00-0000-4000-8000-000000000201",
  },
  screenshot: {
    entryId: "7a1c0a00-0000-4000-8000-000000000002",
    assetId: "7a1c0a00-0000-4000-8000-000000000202",
  },
  gif: {
    entryId: "7a1c0a00-0000-4000-8000-000000000003",
    assetId: "7a1c0a00-0000-4000-8000-000000000203",
  },
} as const;

async function seedTrash(meta: string, fixtures: string, now: number) {
  const trashDir = path.join(meta, "trash");
  await mkdir(trashDir, { recursive: true });
  const entries: TrashSeedEntry[] = [
    {
      entryId: TRASH_SEED.recording.entryId,
      originalId: "Old walkthrough",
      assetId: TRASH_SEED.recording.assetId,
      title: "Old walkthrough",
      mediaKind: "recording",
      trashedAgoMs: 2 * DAY,
      mediaSource: FIXTURE_FILES.cut(4),
      mediaRel: "Old walkthrough.mp4",
      thumbnailSource: FIXTURE_FILES.thumbnail,
      sidecar: {
        sidecarVersion: 2,
        assetId: TRASH_SEED.recording.assetId,
        title: "Old walkthrough",
        durationSeconds: 4,
        createdAt: now - 12 * DAY,
      },
      cloud: true,
    },
    {
      entryId: TRASH_SEED.screenshot.entryId,
      originalId: "Old dashboard",
      assetId: TRASH_SEED.screenshot.assetId,
      title: "Old dashboard",
      mediaKind: "screenshot",
      trashedAgoMs: 10 * DAY,
      mediaSource: FIXTURE_FILES.screens[1]!,
      mediaRel: "Old dashboard.png",
      sidecar: {
        sidecarVersion: 2,
        assetId: TRASH_SEED.screenshot.assetId,
        title: "Old dashboard",
        createdAt: now - 9 * DAY,
      },
    },
    {
      entryId: TRASH_SEED.gif.entryId,
      originalId: "Old loop",
      assetId: TRASH_SEED.gif.assetId,
      title: "Old loop",
      mediaKind: "gif",
      trashedAgoMs: 25 * DAY,
      mediaSource: FIXTURE_FILES.gif,
      mediaRel: "Old loop.gif",
      thumbnailSource: FIXTURE_FILES.thumbnail,
      sidecar: {
        sidecarVersion: 2,
        assetId: TRASH_SEED.gif.assetId,
        title: "Old loop",
        createdAt: now - 20 * DAY,
      },
    },
  ];
  for (const entry of entries) {
    const entryDir = path.join(trashDir, entry.entryId);
    const entryMeta = path.join(entryDir, ".kaipu");
    await mkdir(entryMeta, { recursive: true });
    const mediaPath = path.join(entryDir, entry.mediaRel);
    await copyFile(path.join(fixtures, entry.mediaSource), mediaPath);
    const sidecarRel = `.kaipu/${entry.originalId}.json`;
    const sidecarPath = path.join(entryDir, sidecarRel);
    await writeJson(sidecarPath, entry.sidecar);
    const originalPaths = [entry.mediaRel, sidecarRel];
    let bytes = (await stat(mediaPath)).size + (await stat(sidecarPath)).size;
    if (entry.thumbnailSource) {
      const thumbRel = `.kaipu/${entry.originalId}.jpg`;
      const thumbPath = path.join(entryDir, thumbRel);
      await copyFile(path.join(fixtures, entry.thumbnailSource), thumbPath);
      originalPaths.push(thumbRel);
      bytes += (await stat(thumbPath)).size;
    }
    const trashedAt = now - entry.trashedAgoMs;
    await writeJson(path.join(entryDir, "manifest.json"), {
      version: 1,
      state: "trashed",
      kind: "trash",
      deviceId: DEVICE_ID,
      assetId: entry.assetId,
      originalId: entry.originalId,
      originalPaths,
      trashedAt,
      bytes,
      title: entry.title,
      mediaKind: entry.mediaKind,
      ...(entry.cloud ? { cloud: { userId: "ui-catalog-account", deletePending: false } } : {}),
    });
  }
}

/** Build the catalog's workspace in `vaultDir` (an empty, throwaway folder). */
export async function seedCatalogVault(vaultDir: string, options: SeedOptions): Promise<void> {
  const { now } = options;
  if (options.content === "missing") {
    await rm(vaultDir, { recursive: true, force: true });
    return;
  }
  const fixtures = options.fixturesDir ?? FIXTURES_DIR;
  const meta = path.join(vaultDir, ".kaipu");
  await mkdir(path.join(meta, "workspace"), { recursive: true });
  // The registry adopts this identity on first launch, so the app calls the folder by this
  // name instead of the folder's random temp name or "Default workspace".
  const identityPath = path.join(meta, "workspace", "identity.json");
  await writeJson(identityPath, {
    version: 1,
    id: WORKSPACE_ID,
    name: WORKSPACE_NAME,
    color: "lagoon",
    initials: "DW",
    createdAt: now - 30 * DAY,
  });
  if (options.synced) markSyncedWorkspace(identityPath);
  if (options.sweep) {
    for (const shot of SWEEP_OLD_SHOTS) {
      await copyFile(
        path.join(fixtures, FIXTURE_FILES.screens[shot.file]),
        path.join(vaultDir, `${shot.stem}.png`),
      );
      await writeJson(path.join(meta, `${shot.stem}.json`), {
        sidecarVersion: 2,
        assetId: shot.assetId,
        title: shot.title,
        createdAt: now - shot.ago,
      });
    }
  }

  if (options.trash) await seedTrash(meta, fixtures, now);
  if (options.content === "empty") return;

  await writeJson(path.join(meta, "tags.json"), {
    version: 1,
    tags: TAGS.map((tag, index) => ({
      id: tag.id,
      name: tag.name,
      slug: tag.name.toLowerCase(),
      color: tag.color,
      createdAt: now - (20 - index) * DAY,
      updatedAt: now - (20 - index) * DAY,
      createdOn: DEVICE_ID,
      updatedOn: DEVICE_ID,
      deletedAt: null,
    })),
  });

  const recordings = [
    ...(options.floatingImages ? [FLOATING_RECORDING] : []),
    ...(options.joinedRecordings ? JOINED_RECORDINGS : []),
    ...(options.slideSequence ? [SLIDES_RECORDING] : []),
    ...(options.manyClipsRecording ? [LONG_SEQUENCE_RECORDING] : []),
    ...(options.cursorRecording ? [CURSOR_RECORDING] : []),
    ...(options.cameraRecordings ? CAMERA_RECORDINGS : []),
    ...(options.sweep ? [SWEEP_OLD_RECORDING] : []),
    ...RECORDINGS.map((it) =>
      options.splitWeeklySync && it.assetId === ASSETS.weeklySync
        ? {
            ...it,
            cut: 12 as const,
            clips: [
              [0, 4],
              [4, 8],
              [8, 12],
            ] as const,
          }
        : it,
    ),
  ];
  for (const item of recordings) await seedRecording(vaultDir, meta, fixtures, now, item);
  if (options.transcripts) await seedTranscripts(vaultDir, meta);

  for (const shot of SCREENSHOTS) {
    await copyFile(
      path.join(fixtures, FIXTURE_FILES.screens[shot.file]),
      path.join(vaultDir, `${shot.stem}.png`),
    );
    await writeJson(path.join(meta, `${shot.stem}.json`), {
      sidecarVersion: 2,
      assetId: shot.assetId,
      title: shot.title,
      createdAt: now - shot.ago,
      ...tagIdsOf("tags" in shot ? shot.tags : []),
    });
  }

  if (options.frameCaptures) {
    await copyFile(
      path.join(fixtures, FIXTURE_FILES.screens[0]),
      path.join(vaultDir, `${ITEM_IDS.weeklyFrame}.png`),
    );
    await writeJson(path.join(meta, `${ITEM_IDS.weeklyFrame}.json`), {
      sidecarVersion: 2,
      assetId: ASSETS.weeklyFrame,
      title: ITEM_IDS.weeklyFrame,
      createdAt: now - 14 * DAY + 5 * 60_000,
      sourceVideoAssetId: ASSETS.weeklySync,
    });
  }

  if (options.corruptCanvas) {
    await writeFile(path.join(meta, `${SCREENSHOTS[0].stem}.canvas.json`), "{ not json\n");
  }

  if (options.textScreenshot) {
    await copyFile(TEXT_FIXTURE, path.join(vaultDir, `${TEXT_SHOT.stem}.png`));
    await writeJson(path.join(meta, `${TEXT_SHOT.stem}.json`), {
      sidecarVersion: 2,
      assetId: ASSETS.textShot,
      title: TEXT_SHOT.title,
      createdAt: now - TEXT_SHOT.ago,
    });
  }

  if (options.colorsScreenshots) {
    const extras = [
      {
        file: FIXTURE_FILES.colorsShot,
        assetId: ASSETS.colorsShot,
        stem: ITEM_IDS.colorsShot,
        ago: 5 * HOUR,
      },
      {
        file: FIXTURE_FILES.photoShot,
        assetId: ASSETS.photoShot,
        stem: ITEM_IDS.photoShot,
        ago: 7 * HOUR,
      },
    ];
    for (const shot of extras) {
      await copyFile(path.join(fixtures, shot.file), path.join(vaultDir, `${shot.stem}.png`));
      await writeJson(path.join(meta, `${shot.stem}.json`), {
        sidecarVersion: 2,
        assetId: shot.assetId,
        title: shot.stem,
        createdAt: now - shot.ago,
      });
    }
  }

  if (options.mockShots) {
    for (const shot of MOCK_SHOTS) {
      const target = path.join(vaultDir, `${shot.stem}.png`);
      if (shot.source === "settings") {
        await copyFile(path.join(fixtures, FIXTURE_FILES.screens[0]), target);
      } else {
        await writeFile(target, shot.source === "sizes" ? stepSizesPng() : redactionPng());
      }
      await writeJson(path.join(meta, `${shot.stem}.json`), {
        sidecarVersion: 2,
        assetId: shot.assetId,
        title: shot.stem,
        createdAt: now - shot.ago,
      });
    }
  }

  if (options.lockedRedaction) await seedLockedRedactionShot(vaultDir, meta, fixtures, now);

  if (options.inspectShots) {
    await copyFile(P3_FIXTURE, path.join(vaultDir, `${P3_SHOT.stem}.png`));
    await writeJson(path.join(meta, `${P3_SHOT.stem}.json`), {
      sidecarVersion: 2,
      assetId: ASSETS.p3Shot,
      title: P3_SHOT.title,
      createdAt: now - P3_SHOT.ago,
    });
    await copyFile(
      path.join(fixtures, FIXTURE_FILES.screens[0]),
      path.join(vaultDir, `${PINS_SHOT.stem}.png`),
    );
    await writeJson(path.join(meta, `${PINS_SHOT.stem}.json`), {
      sidecarVersion: 2,
      assetId: ASSETS.pinsShot,
      title: PINS_SHOT.title,
      createdAt: now - PINS_SHOT.ago,
    });
  }

  if (options.reconcile === "fixable") {
    await copyFile(path.join(fixtures, FIXTURE_FILES.cut(4)), path.join(vaultDir, "clip-0001.mp4"));
    await writeJson(path.join(meta, "clip-0001.json"), {
      sidecarVersion: 2,
      assetId: "c0a1a10c-0000-4000-8000-000000000301",
      title: "Planning call",
      durationSeconds: 4,
      createdAt: now - 12 * DAY,
    });
  } else if (options.reconcile === "attention") {
    await copyFile(
      path.join(fixtures, FIXTURE_FILES.cut(4)),
      path.join(vaultDir, "Planning call.mp4"),
    );
    await writeFile(path.join(meta, "Planning call.json"), "{ not json\n");
  }

  await copyFile(path.join(fixtures, FIXTURE_FILES.gif), path.join(vaultDir, "Loop preview.gif"));
  await copyFile(path.join(fixtures, FIXTURE_FILES.thumbnail), path.join(meta, "Loop preview.jpg"));
  await writeJson(path.join(meta, "Loop preview.json"), {
    sidecarVersion: 2,
    assetId: ASSETS.loopGif,
    title: "Loop preview",
    durationSeconds: 4,
    createdAt: now - 10 * DAY,
    derivedFromAssetId: ASSETS.lightCopy,
    gifWidth: 480,
    gifHeight: 270,
    gifFps: 10,
  });
  if (options.favorites) {
    for (const stem of ["Release demo", "Settings page"]) {
      const file = path.join(meta, `${stem}.json`);
      const sidecar = JSON.parse(await readFile(file, "utf-8")) as Record<string, unknown>;
      await writeJson(file, { ...sidecar, favorite: true });
    }
  }
}
