import { ROUTES, type RoutePath } from "./routes";
import type { FlagName } from "./analytics";
import type { AppSettings } from "./types/ipc";

/**
 * The typed UI map: every screen of the desktop app, the named areas on it, and the states
 * each area can look like (features/ui-state-catalog). The UI state catalog walks it, and
 * `ui-catalog/coverage.test.ts` fails when a route, a window kind or an area is missing from it.
 *
 * An area is a zone a person would point at and name (`record.mic`, `library.sortMenu`). Its
 * root element carries `data-ui-area="<screen>.<area>"` through `uiArea()` in the renderer
 * (`lib/ui-area.ts`); the catalog crops by that attribute, never by visible text. `states`
 * lists the distinct looks, not every prop combination. `gatedBy` names what an area depends
 * on (a feature flag, a setting, a permission, the account); the catalog shoots both sides.
 *
 * A new UI feature adds its screens, areas and states here in the same PR, spreads
 * `uiArea("<AreaId>")` on each area root, and adds a catalog state per area.
 *
 * Literals only: `src/shared/**` is reachable from the preload bundle, which externalizes
 * workspace packages and cannot load their TypeScript at runtime. This file imports from
 * `./routes`, `./analytics` and `./types/ipc` (types only) and from nothing under `@kaipu/*`;
 * `ui-map.test.ts` pins that.
 */

/** The render targets that are floating windows, selected by the `?window=` query param. */
export const WINDOW_KINDS = [
  "capture-panel",
  "control-bar",
  "camera-bubble",
  "capture-overlay",
  "capture-toast",
  "recording-ready",
  "recording-shade",
] as const;
export type WindowKind = (typeof WINDOW_KINDS)[number];

/** What an area depends on. The catalog shoots an area on both sides of each gate. */
export type Gate =
  | { readonly flag: FlagName }
  | { readonly setting: keyof AppSettings }
  | {
      readonly recordingSetting: "isMicrophoneEnabled" | "isSystemAudioEnabled" | "isCameraEnabled";
    }
  | { readonly permission: "screen" | "microphone" | "camera" | "accessibility" }
  | { readonly account: "signed-out" | "signed-in" | "cloud" };

export interface AreaSpec {
  /** The distinct looks of the area; at least one. */
  readonly states: readonly [string, ...string[]];
  readonly gatedBy?: readonly [Gate, ...Gate[]];
}

type Areas = { readonly [area: string]: AreaSpec };

/** A route that renders a page, or a Settings child (`/settings/<child>`). */
type ScreenRoute = RoutePath | `/settings/${string}`;

export type ScreenSpec =
  /** A page the router renders. */
  | { readonly kind: "route"; readonly route: ScreenRoute; readonly areas: Areas }
  /** A route that only redirects: nothing to capture. */
  | { readonly kind: "route"; readonly route: ScreenRoute; readonly redirect: true }
  /** A route that exists but cannot be captured; the reason goes in the README. */
  | { readonly kind: "route"; readonly route: ScreenRoute; readonly notCapturable: string }
  /** A floating window, selected by a query string. */
  | {
      readonly kind: "window";
      readonly window: WindowKind;
      readonly query: `mode=${string}` | `window=${string}`;
      readonly areas: Areas;
    }
  /** Chrome that is on every route (title bar, sidebar, banners, dialogs). */
  | { readonly kind: "chrome"; readonly areas: Areas }
  /** A takeover drawn over the app. */
  | { readonly kind: "overlay"; readonly areas: Areas };

export const UI_MAP = {
  // ── Routes ────────────────────────────────────────────────────────────────
  record: {
    kind: "route",
    route: ROUTES.record,
    areas: {
      page: { states: ["idle", "recording", "paused"] },
      workspaceNotice: { states: ["notConnected"] },
      reconcileBanner: { states: ["fixable", "attention"] },
      // The two entry cards: the whole card opens the selector. The Screenshot card has no
      // "window": Capture window is switched off (`ENABLED_CAPTURE_MODES`). "locked": dimmed
      // and not clickable during a take, under the recording bar; so is the Instant line.
      screenshotCard: {
        states: ["frame", "screen", "locked"],
        gatedBy: [{ setting: "screenshotMode" }],
      },
      recordingCard: {
        states: ["frame", "window", "screen", "locked"],
        gatedBy: [{ setting: "recordingMode" }],
      },
      instantLine: { states: ["default", "locked"] },
      // Recording setup: the heading, its hint, and the Microphone, System audio and Camera
      // cards below it. It stays live during a take. Each card has two zones (NIW2-882): the
      // name and ON/OFF readout toggle the source, the device and chevron open its panel.
      // `toggleHover` / `deviceHover` are the pointer on each zone, shown on the Microphone
      // card (the three cards share one component and stylesheet).
      setup: { states: ["default"] },
      mic: {
        states: ["on", "off", "toggleHover", "deviceHover"],
        gatedBy: [{ recordingSetting: "isMicrophoneEnabled" }, { permission: "microphone" }],
      },
      micPopover: { states: ["open"], gatedBy: [{ recordingSetting: "isMicrophoneEnabled" }] },
      audio: {
        states: ["on", "off", "unavailable"],
        gatedBy: [{ recordingSetting: "isSystemAudioEnabled" }],
      },
      audioPopover: {
        states: ["open"],
        gatedBy: [{ recordingSetting: "isSystemAudioEnabled" }],
      },
      camera: {
        states: ["on", "off", "blocked"],
        gatedBy: [{ recordingSetting: "isCameraEnabled" }, { permission: "camera" }],
      },
      cameraPopover: { states: ["open"], gatedBy: [{ recordingSetting: "isCameraEnabled" }] },
      // Drawn only when the input is on and its permission is denied.
      micNotice: {
        states: ["denied"],
        gatedBy: [{ recordingSetting: "isMicrophoneEnabled" }, { permission: "microphone" }],
      },
      cameraNotice: {
        states: ["denied"],
        gatedBy: [{ recordingSetting: "isCameraEnabled" }, { permission: "camera" }],
      },
      sourcePicker: {
        states: ["loading", "screens", "windows", "empty", "noScreenAccess"],
        gatedBy: [{ permission: "screen" }],
      },
      countdown: { states: ["running"], gatedBy: [{ setting: "recordingCountdownSeconds" }] },
      recordingIndicator: { states: ["recording", "paused"] },
      recordingControls: { states: ["recording", "paused"] },
    },
  },
  library: {
    kind: "route",
    route: ROUTES.library,
    areas: {
      page: { states: ["items", "empty", "noMatch", "error", "loading"] },
      workspaceNotice: { states: ["notConnected"] },
      /** Header text while a synced folder's check is slow (AC1). */
      folderStatus: { states: ["checking"], gatedBy: [{ flag: "synced-workspaces" }] },
      /** Header link that opens "Use one library on several Macs" (AC6). */
      helpLink: { states: ["visible"], gatedBy: [{ flag: "synced-workspaces" }] },
      /** The panel the help link opens. */
      sharedLibraryHelp: { states: ["open"], gatedBy: [{ flag: "synced-workspaces" }] },
      toolbar: { states: ["default"] },
      sortMenu: { states: ["closed", "open"] },
      /** The open list: positioned below the button, outside its box, so its own area. */
      sortOptions: { states: ["open"] },
      kindFilter: { states: ["all", "recordings", "screenshots"] },
      storageFilter: { states: ["all", "local", "cloud"], gatedBy: [{ account: "cloud" }] },
      favoriteFilter: { states: ["all", "favorites"] },
      tagFilter: { states: ["noTags", "tags"] },
      reconcileBanner: { states: ["fixable", "attention"] },
      grid: { states: ["items"] },
      list: { states: ["items"] },
      emptyState: { states: ["empty", "noMatch", "error", "loading"] },
      readyCopyCard: { states: ["ready"] },
      videoCard: {
        states: [
          "recording",
          "webcam",
          "screenshot",
          "gif",
          "selected",
          "favorite",
          "cloudOnly",
          "notDownloaded",
          "notInLibrary",
          "stillCopying",
        ],
      },
      // notDownloaded (card and row): the provider offloaded the file (synced workspace), so the
      // poster is the "Not downloaded" cloud icon and label instead of a frame.
      videoRow: {
        states: [
          "recording",
          "screenshot",
          "selected",
          "notDownloaded",
          "notInLibrary",
          "stillCopying",
        ],
      },
      // The Transcribe action on a card and on a row (NIW2-818): an icon button on a local
      // recording where the engine runs. needsModel is the same button, whose click
      // opens the download dialog; running shows "Transcribing 3/12" with a Cancel; done is the
      // non-clickable "Transcribed" badge.
      // Download on an evicted item's poster (shared library): ready is the button, downloading
      // shows the percentage with Cancel, stalled offers Retry after 60 s without progress.
      evictedDownload: {
        states: ["ready", "downloading", "stalled", "failed"],
        gatedBy: [{ flag: "synced-workspaces" }],
      },
      videoCardTranscribe: {
        states: ["needsModel", "ready", "running", "done"],
      },
      videoRowTranscribe: {
        states: ["needsModel", "ready", "running", "done"],
      },
      // The speech model offer a Transcribe click opens when the model is missing. It is a
      // dialog over the whole window, so its own area, not part of the button's box.
      transcribeModelDialog: { states: ["open"] },
      selectionBar: { states: ["selecting", "moving"] },
      tagPanel: { states: ["item", "all"] },
      quota: {
        states: [
          "loading",
          "ok",
          "warning75",
          "warning90",
          "stale",
          "error",
          "sessionExpired",
          "notAvailable",
          "uploadsPaused",
          "noCap",
        ],
        gatedBy: [{ flag: "cloud-uploads" }, { account: "cloud" }],
      },
      transfersButton: { states: ["idle", "active"], gatedBy: [{ flag: "cloud-uploads" }] },
      transfersPanel: {
        states: [
          "empty",
          "queued",
          "preparing",
          "uploading",
          "verifying",
          "downloading",
          "pausedOffline",
          "pausedAuth",
          "interrupted",
          "cancelling",
          "failed",
          "deleting",
        ],
        gatedBy: [{ flag: "cloud-uploads" }],
      },
      transferStatus: {
        states: [
          "queued",
          "preparing",
          "uploading",
          "verifying",
          "downloading",
          "pausedOffline",
          "pausedAuth",
          "interrupted",
          "cancelling",
          "failed",
          "deleting",
        ],
        gatedBy: [{ flag: "cloud-uploads" }],
      },
      switchToManualDialog: { states: ["open"], gatedBy: [{ flag: "cloud-uploads" }] },
      sweepButton: { states: ["count", "zero"], gatedBy: [{ flag: "library-sweep" }] },
      sweepNudge: { states: ["visible"], gatedBy: [{ flag: "library-sweep" }] },
      sweep: { states: ["intro", "deck", "summary"], gatedBy: [{ flag: "library-sweep" }] },
      sweepLeft: { states: ["default"], gatedBy: [{ flag: "library-sweep" }] },
      sweepRight: { states: ["default", "noCap"], gatedBy: [{ flag: "library-sweep" }] },
      sweepTrashNotice: { states: ["shown"], gatedBy: [{ flag: "library-sweep" }] },
      sweepCloudSheet: {
        states: ["signed-out", "local-only", "email-unverified", "tooBig", "overQuota"],
        gatedBy: [{ flag: "library-sweep" }, { flag: "cloud-uploads" }],
      },
      sweepInspect: { states: ["open"], gatedBy: [{ flag: "library-sweep" }] },
      sweepFreeNowDialog: { states: ["confirm"], gatedBy: [{ flag: "library-sweep" }] },
      sweepToast: { states: ["finished"], gatedBy: [{ flag: "library-sweep" }] },
    },
  },
  libraryDetail: {
    kind: "route",
    route: ROUTES.libraryDetail,
    areas: {
      page: { states: ["recording", "screenshot", "gif", "loading"] },
      missing: { states: ["notFound"] },
      header: { states: ["recording", "screenshot", "gif", "cloudOnly"] },
      details: { states: ["recording", "edited", "stale", "copy"] },
      postRecordingCard: { states: ["fresh"], gatedBy: [{ setting: "showRecordingSavedCard" }] },
      savedNotice: { states: ["shown"] },
      // imageHover: the pointer over a screenshot shows the copy button in its corner.
      // notDownloaded: the provider offloaded the file (synced workspace), so nothing plays.
      preview: {
        states: ["video", "image", "imageHover", "gif", "unavailable", "notDownloaded"],
      },
      // notDownloaded: the provider offloaded the file, so Edit video, Edit image and Open file are disabled.
      actions: { states: ["recording", "screenshot", "gif", "cloudOnly", "notDownloaded"] },
      // The Transcribe action beside Edit video (NIW2-818), icon and word, where the engine runs; the
      // states are the same looks as on a Library card.
      transcribe: {
        states: ["needsModel", "ready", "running", "done"],
      },
      transcribeModelDialog: { states: ["open"] },
      // Tab states keep their ids: "destinations" is the Export tab, "versions" the Copies tab.
      tabs: { states: ["destinations", "versions", "transcript", "details", "captures"] },
      // The Transcript tab (NIW2-870): the editor's TranscriptPanel beside the detail video, shown
      // where the engine runs or a transcript exists; the states are the panel's own views, see `viewState`.
      transcriptPanel: {
        states: ["idle", "needsModel", "transcribing", "done", "stale", "staleRerunning"],
      },
      // VersionsList, the "Copies" tab (shown only with a copy or a running export, NIW2-894): the
      // original with the copies made from it; a copy viewed on its own page (the Viewing pill
      // sits on that row); a copy being made; a copy whose original was deleted.
      versions: {
        states: ["withCopies", "copy", "running", "sourceDeleted"],
      },
      itemDetails: { states: ["recording", "screenshot", "gif"] },
      // The frame captures taken from this video in the editor (NIW2-764), under the tab's
      // content; only a video with at least one capture has it.
      captures: { states: ["list"] },
      // A capture's own page: the line naming the video it came from, linking to that moment.
      captureSource: { states: ["linked"] },
      // DestinationsList: "heavy" adds the heavy-to-send line under the rows (over 25 MB).
      destinations: { states: ["ready", "heavy"] },
      // The ••• menu floats below its button, outside the actions box, so it is its own area.
      itemMenu: { states: ["open", "favorite"] },
    },
  },
  trash: {
    kind: "route",
    route: ROUTES.trash,
    areas: {
      page: { states: ["items", "empty", "loading", "error"] },
      header: { states: ["items", "empty"] },
      // `elsewhere`: a card whose cloud copy belongs to another account or server.
      grid: { states: ["items", "elsewhere"] },
      emptyState: { states: ["empty", "loading", "error"] },
      confirmDialog: { states: ["deleteNow", "emptyTrash"] },
    },
  },
  export: {
    kind: "route",
    route: ROUTES.export,
    areas: {
      page: { states: ["ready", "loading", "notFound", "notExportable"] },
      header: { states: ["default"] },
      // Not gated by `exportQuality`: that setting only preselects a row in the editor's export
      // sheet; this page never reads it.
      stage: { states: ["nothingPicked", "destinationPicked"] },
      destinationRow: { states: ["default", "selected"] },
      // "Change video": the Library's originals in a modal, a list beside a muted quick look,
      // with the video on screen selected and tagged "Exporting now".
      pickVideoModal: { states: ["open"] },
    },
  },
  exportNew: {
    kind: "route",
    route: ROUTES.exportNew,
    areas: {
      page: { states: ["empty", "dragging"] },
      header: { states: ["default"] },
      dropZone: { states: ["idle", "dragging", "importing"] },
      recentExports: { states: ["list"] },
      // "Pick from Library": the same modal with the newest original selected and no tag.
      pickVideoModal: { states: ["open"] },
    },
  },
  prepare: { kind: "route", route: ROUTES.prepare, redirect: true },
  prepareNew: { kind: "route", route: ROUTES.prepareNew, redirect: true },
  // The Screenshots page merged into Capture (`record`): the old route only redirects.
  screenshots: { kind: "route", route: ROUTES.screenshots, redirect: true },
  editor: {
    kind: "route",
    route: ROUTES.editor,
    areas: {
      page: { states: ["videos", "images"] },
      tabs: { states: ["videos", "images"] },
      startImage: { states: ["default", "clipboard"] },
      continue: { states: ["default", "showOlder"] },
      hero: { states: ["video", "image"] },
      emptyContinue: { states: ["videos", "images"] },
    },
  },
  editorNew: {
    kind: "route",
    route: ROUTES.editorNew,
    areas: {
      page: { states: ["waiting"] },
      pasteZone: { states: ["waiting", "empty"] },
    },
  },
  editorVideo: {
    kind: "route",
    route: ROUTES.editorVideo,
    areas: {
      page: { states: ["loaded"] },
      preview: {
        states: ["frame", "zoomSelected", "framingBox", "overlaySelected", "differentAspect"],
      },
      cursor: { states: ["visible"], gatedBy: [{ flag: "native-cursor-capture" }] },
      cursorInspector: { states: ["open"], gatedBy: [{ flag: "native-cursor-capture" }] },
      // The Captures panel (NIW2-764): this video's frame captures, in the right column in
      // place of the inspector. `empty` has none yet; `list` shows them, newest first.
      // hover: the veil with Go to over a capture's image; duplicate: Capture frame (top bar)
      // at a moment already captured outlines the saved one; confirmDelete: the confirmation
      // dialog a capture's Delete button opens.
      capturesPanel: {
        states: ["empty", "list", "hover", "duplicate", "confirmDelete", "addFromLibrary"],
        // addFromLibrary: the row's Add from Library button, which exists only with the flag on;
        // it opens that modal on Screenshots with the capture selected and adds nothing itself.
        gatedBy: [{ flag: "timeline-levels" }],
      },
      // The Add from Library modal (NIW2-790), behind the `timeline-levels` flag: a sheet over the
      // editor opened by the transport's Add recording button, or by a capture's Add from Library
      // button. The right column is the preview, a placement strip (a mini timeline of the real
      // sequence with the new item in pink, and one sentence), and a split Add button: its big
      // part adds at the chosen destination, its arrow opens the menu of them (NIW2-829).
      // recordings: the Recordings tab, a compact list with the first row selected and previewed,
      // and the Add button at "After this clip"; screenshots: the Screenshots tab, a card grid
      // with the "From this recording" tag and no card selected yet; screenshotSelected: a card
      // selected, with the strip and the Add button at "Over the video"; noMatch: a search that
      // matches no recording; destinationMenu: the arrow's menu open over the strip, with
      // "Over the video" disabled for a recording; sameAsEnd: the playhead on the last clip, where
      // "After this clip" says it is the same as "At the end"; longSequence: ten clips with the
      // playhead in the fifth, so the strip folds the far clips into "N clips" groups.
      addFromLibrary: {
        states: [
          "recordings",
          "screenshots",
          "screenshotSelected",
          "noMatch",
          "destinationMenu",
          "sameAsEnd",
          "longSequence",
        ],
        gatedBy: [{ flag: "timeline-levels" }],
      },
      // The "Insert here" bar and pill on the Clips row while a recording is dragged over it: it
      // exists only during the drag, and nothing drags a recording today (NIW2-789 reuses it).
      insertIndicator: { states: ["visible"], gatedBy: [{ flag: "timeline-levels" }] },
      // The Transcript panel (NIW2-818): the words of the edited video, in the right column in
      // place of the inspector, where the engine runs or a transcript exists. One state per look: `idle` is a
      // video with no transcript and the Transcribe button; `needsModel` explains the speech model
      // and opens its offer; `downloading` shows the offer's progress; `transcribing` the job's
      // progress with Cancel; `done` the paragraphs; `unresolved` the same with the stretches the
      // engine could not recognise marked and a note; `stale` a banner over the old words after
      // the recording changed; `staleRerunning` the same banner while the automatic re-run (or
      // Transcribe again) works: progress and Cancel replace its button; `failed` the reason and Try again (also an unreadable file);
      // `noAudio` a video without an audio track;
      // `busy` another video's job holds the engine; `loading` while the file is read.
      transcriptPanel: {
        states: [
          "idle",
          "needsModel",
          "downloading",
          "transcribing",
          "done",
          "unresolved",
          "stale",
          "staleRerunning",
          "failed",
          "noAudio",
          "busy",
          "loading",
        ],
      },
      // The Export menu under the Transcript panel's Export button (NIW2-818 M3): SubRip, WebVTT
      // and plain text. Portalled to the body, so it is its own area, not part of the panel's.
      transcriptExportMenu: { states: ["open"] },
      // The camera bubble in the preview. `resizeHandles` is the bubble selected: four corner
      // handles on its box (a drag resizes it with the opposite corner fixed), drawn in a
      // preview-only overlay beside the bubble and so never in the export.
      webcam: { states: ["visible", "resizeHandles"] },
      // The card that asks where a dropped camera bubble belongs: `asking` offers a new part,
      // `noRoom` has less than a second before the next block or the end, so that choice is off.
      webcamDrop: { states: ["asking", "noRoom"] },
      // The paused preview's marks around the bubble: `originalLabel` is the label on the bubble
      // in the original position; `partRoute` is a part's ghost bubble, dotted route and chip;
      // `hiddenOutline` is the dashed outline where a hidden range would show the camera.
      webcamMarks: { states: ["originalLabel", "partRoute", "hiddenOutline"] },
      // The Camera panel in the inspector (camera parts, drag-first): `thisPart` is the tab with
      // a part selected, `noPart` the same tab with no part under the playhead (a sentence and
      // no button), `wholeVideo` the other tab (the original position, shape, size as S, M or L,
      // mirror, shadow, shrink), `sizeCustom` that tab on a size no button has (none pressed),
      // `hiddenRange` the panel for a selected hidden range.
      webcamPanel: {
        states: ["thisPart", "noPart", "wholeVideo", "sizeCustom", "hiddenRange"],
      },
      // Floating images over the Clips sequence (features/video-editor-timeline, NIW2-771), behind
      // the `timeline-levels` flag. mediaLayer: the images drawn in the preview, `selected` adds
      // the frame with its four corner handles, `selectedFull` the same on a Full image.
      // mediaPanel: the inspector of a selected image (Full, Box, forward/backward, fades, Delete),
      // here with an overlapping pair. timelineMediaRows: the rows above the sequence in the Clips
      // section (drawn by the timeline strip), here with two overlapping images.
      mediaLayer: { states: ["selected", "selectedFull"], gatedBy: [{ flag: "timeline-levels" }] },
      mediaPanel: { states: ["overlapping"], gatedBy: [{ flag: "timeline-levels" }] },
      timelineMediaRows: { states: ["twoImages"], gatedBy: [{ flag: "timeline-levels" }] },
      // addRecordingOpen: the Add recording button at the left end, lit while its modal is open
      // (it exists only with `timeline-levels` on).
      transport: {
        states: ["paused", "playing", "withCounts", "speedChanged", "zoomed", "addRecordingOpen"],
      },
      toolRail: { states: ["default", "annotate", "privacy"] },
      toolFlyout: { states: ["audio"] },
      tracksPopover: { states: ["open"] },
      // The Timeline guide (NIW2-679): a dialog over the editor, one tab per lane.
      trackGuide: { states: ["clips", "zooms", "webcam"] },
      toolbar: { states: ["default", "saving", "saved"] },
      // The banner over a read-only editor (NIW2-912): a synced project whose files are only in the
      // cloud or could not be read, or whose save was refused. `shown` is the banner with the
      // tools, inspector and timeline disabled. `damaged`: the saved edit does not parse or misses an
      // asset, so the banner says the project is damaged instead of "only in the cloud".
      readOnlyBanner: { states: ["shown", "damaged"] },
      // The Transcribe action in the top bar (NIW2-818), icon and word, where the engine runs; the
      // states are the same looks as on a Library card.
      transcribe: {
        states: ["needsModel", "ready", "running", "done"],
      },
      transcribeModelDialog: { states: ["open"] },
      zoomInspector: { states: ["liveZoomed", "framing"] },
      detectionPanel: { states: ["withZooms"] },
      // webcamBlock: a camera part or hidden range selected; `webcam` is the bubble selected
      // (the Camera panel opens on it, see `webcamPanel`).
      inspector: {
        states: ["detection", "zoom", "mute", "webcam", "webcamBlock", "annotation", "privacy"],
      },
      // The Background section at the top of the inspector with nothing selected
      // (features/video-editor-background): `default` is none with the sliders disabled, `set` is a
      // preset with padding, corners, shadow.
      background: { states: ["default", "set"] },
      // A scene with recordings joined into it (features/video-editor-timeline, NIW2-780):
      // twoRecordings labels each clip
      // with its recording's name and length and draws a joined clip from its own file;
      // recordingHover outlines every clip of the hovered clip's recording; recordingMissing is a
      // clip whose joined recording is gone (hatched, "Recording missing: <title>");
      // recordingAdded: the sequence right after Add from Library added a recording (NIW2-782);
      // threeSlides: a clip followed by three slides, all on the one Clips row (NIW2-817);
      // filmstripZoomed: zoomed to 2000% with `zoom-filmstrip` on, every Clips tile drawn from a
      // frame of its own time (NIW2-844).
      timeline: {
        states: [
          "default",
          "zoomed",
          "twoRecordings",
          "recordingHover",
          "recordingMissing",
          "recordingAdded",
          "threeSlides",
          "filmstripZoomed",
        ],
      },
      zoomLane: { states: ["empty", "segments"] },
      // cameraBlock: a part, with its small frame, name and the wedge of its slide at its start;
      // originalStretch: the dashed stretch where the camera stays in its original position;
      // narrowSelected: a selected part drawn narrower than its glyph (a few pixels, on a long
      // recording), with its two edge handles spread apart so both can be grabbed.
      // noCamera: the span over a clip whose recording has no webcam while another one has.
      webcamLane: {
        states: ["segments", "cameraBlock", "originalStretch", "narrowSelected", "noCamera"],
      },
      // The card over a Camera-lane stretch after about 120 ms of hovering: a part, a hidden
      // range or the original stretch, with its range, length and how it arrives. A tooltip
      // drawn in the page's top layer, so it is its own area and not part of the lane.
      webcamLaneCard: { states: ["hover"] },
      privacyLane: { states: ["empty", "regions"] },
      // `waveform` draws the loudness bars; `waveformMuted` is a hatched block over dimmed bars
      // (NIW2-775). `empty` (the empty-state text) is left only for a recording without an
      // audio track, which the seeded vault does not have.
      audioLane: {
        states: ["empty", "mutedRanges", "allMuted", "waveform", "waveformMuted"],
      },
      exportSheet: { states: ["open"], gatedBy: [{ setting: "exportQuality" }] },
    },
  },
  editorImage: {
    kind: "route",
    route: ROUTES.editorImage,
    areas: {
      page: { states: ["saved"] },
      // B1 (default), B2 (a tool's tooltip) and B3 (below 1000 px: the folded toolbar).
      toolbar: { states: ["default", "saved", "tooltip", "compact"] },
      tools: { states: ["select", "annotate", "crop", "step"] },
      // The compact toolbar's Draw and "..." menus and the button that opens the right panel
      // as a sheet (mock B3).
      drawMenu: { states: ["closed", "open"] },
      moreMenu: { states: ["closed", "open"] },
      panelToggle: { states: ["closed", "open"] },
      canvas: {
        states: [
          "default",
          "crop",
          "annotate",
          "step",
          "steps",
          "stepSelected",
          "stepSizes",
          "redacted",
          // The crop applied (NIW2-759): the crop tool left, the stage showing only the cropped part.
          "cropped",
        ],
      },
      canvasView: {
        states: [
          "default",
          "contentOutside",
          "zoomedOut",
          "exportFrame",
          "light",
          "twoImages",
          "justAdded",
          "beautified",
          "offContent",
          // The export frame applied (NIW2-759): the tool left, the stage showing only the frame.
          "exportFrameApplied",
        ],
        gatedBy: [{ flag: "image-canvas" }],
      },
      // The "Cropped" chip (NIW2-759): above the top-left corner of a cropped image (the crop,
      // or the export frame in canvas mode) while the crop tool is not active, shown while the
      // pointer is over the image. Click it, double-click the image or press X to edit the crop.
      cropChip: { states: ["shown"] },
      // The canvas chrome (NIW2-711): the box Copy and Save export, the card the export frame
      // tool opens, and the notice that says where the content went when it is off stage.
      exportBox: {
        states: ["labeled", "quiet"],
        gatedBy: [{ flag: "image-canvas" }],
      },
      exportFrameCard: { states: ["open"], gatedBy: [{ flag: "image-canvas" }] },
      offContentNotice: { states: ["shown"], gatedBy: [{ flag: "image-canvas" }] },
      addImage: { states: ["closed", "open"], gatedBy: [{ flag: "image-canvas" }] },
      // The image exporter (NIW2-852): the button beside PDF and the popover it opens (preset,
      // format, quality, scale, the resulting size), and the line that says a JPEG paints
      // transparent areas white, shown only for JPEG over the "None" background.
      exportImage: { states: ["closed", "open"], gatedBy: [{ flag: "image-canvas" }] },
      exportJpegNotice: { states: ["shown"], gatedBy: [{ flag: "image-canvas" }] },
      // The popover's purpose-named rows (NIW2-914) keep Format, Quality and Scale in a collapsed
      // Advanced section, and say when an added image would lose detail at the chosen row.
      exportAdvanced: { states: ["collapsed", "expanded"], gatedBy: [{ flag: "image-canvas" }] },
      exportDetailHint: { states: ["shown"], gatedBy: [{ flag: "image-canvas" }] },
      // The Library picker (mock E2): the list with the newest selected, the list narrowed by
      // the search field, a search that matches nothing, and a Library with nothing to add.
      libraryPicker: {
        states: ["open", "filtered", "noMatch", "empty"],
        gatedBy: [{ flag: "image-canvas" }],
      },
      redactionStyle: {
        states: ["blur", "solid"],
        gatedBy: [{ flag: "image-canvas" }],
      },
      // Per-image crop mode (NIW2-853): the whole asset dimmed, and the crop window with its
      // pink L corners, edge bars and thirds grid (NIW2-876), entered by a double-click on the
      // image's own pixels or by choosing Crop in the action bar.
      imageCropMode: { states: ["active"], gatedBy: [{ flag: "image-canvas" }] },
      // The floating bar over a selected image, base or added (NIW2-876): the Move | Crop mode
      // control, Corners and Reset. `cropped` is an image with a crop, where Reset is enabled.
      // `cropMode` is the bar while crop mode is open: Crop is the checked mode, and Move leaves.
      imageActionBar: {
        states: ["shown", "cropped", "cropMode"],
        gatedBy: [{ flag: "image-canvas" }],
      },
      redactionLock: { states: ["shown"], gatedBy: [{ flag: "image-canvas" }] },
      redactionNotice: { states: ["shown"], gatedBy: [{ flag: "image-canvas" }] },
      // Inspect mode (NIW2-699): the toolbar button, the floating bar and the loupe chip.
      inspectToggle: { states: ["off", "on"], gatedBy: [{ flag: "image-inspect" }] },
      // In the side panel's Tool tab (NIW2-723): it was a toolbar row, or a floating card where
      // the row had no room.
      inspectBar: {
        states: ["hex", "asCaptured"],
        gatedBy: [{ flag: "image-inspect" }],
      },
      // The Tool tab's Color section (NIW2-911): the picked color's box with its Copy, and the
      // recent picks under it. `empty` is before any click; `picked` has the box filled;
      // `recents` has three recent picks listed.
      inspectColor: {
        states: ["empty", "picked", "recents"],
        gatedBy: [{ flag: "image-inspect" }],
      },
      inspectHud: { states: ["reading"], gatedBy: [{ flag: "image-inspect" }] },
      // The readout while the pointer is off the image (NIW2-712).
      inspectEmpty: { states: ["shown"], gatedBy: [{ flag: "image-inspect" }] },
      // The pill at the foot of the canvas (mock C11) and the one that replaces it after a copy (C4).
      inspectMode: { states: ["collapsed", "legend"], gatedBy: [{ flag: "image-inspect" }] },
      inspectCopied: { states: ["shown"], gatedBy: [{ flag: "image-inspect" }] },
      // The side panel's tab strip: Tool, Beautify and, where Inspect exists, Colors (NIW2-714,
      // NIW2-723). Beautify is selected on open, Tool once a tool is picked or something is
      // selected, Colors while its panel is open.
      panelTabs: { states: ["tool", "beautify", "colors"] },
      // The Tool tab's body (NIW2-723): the active tool's options, which used to float over
      // the stage or sit in the toolbar. `empty` is "No tool selected"; `stroke` is Pen, Box
      // and Arrow (colour, stroke); `size` is Text and Step (colour, size); `stepSelected` adds
      // the renumbering delete line; `redact` is Blur / Solid (canvas mode); `crop` is the
      // export frame card, or the classic Crop / Reset row; `selectText` is the recognition
      // status and its actions (`image-text`); `selection` is a selected annotation with only
      // Delete to offer (an added image); `inspect` is the Inspect controls (`image-inspect`);
      // `imageOptions` is a selected image, the base or an added one, with the same Crop,
      // Corners and Reset as the floating bar (NIW2-876); in crop mode it stays, Crop shown pressed.
      toolPanel: {
        states: [
          "empty",
          "stroke",
          "size",
          "stepSelected",
          "redact",
          "crop",
          "selectText",
          "selection",
          "inspect",
          "imageOptions",
        ],
      },
      // The colors panel (NIW2-704), the Colors tab of the side panel (NIW2-714): the list
      // (`list` is grouped, the default; `grouped` is the same list with a box of
      // near-identical values; `flat` has Group off), one color highlighted, after a copy,
      // a photograph, while it counts, and when the image could not be read.
      inspectColors: {
        states: ["list", "flat", "grouped", "located", "copied", "photo", "counting", "error"],
        gatedBy: [{ flag: "image-inspect" }],
      },
      // The ruler (NIW2-702): its row in the Inspect bar, the run drawn under the cursor, and
      // a run pinned as a `measure` annotation.
      // `loupeOff`: the Ruler section's Loupe switch is off and the magnifier is hidden (NIW2-911).
      inspectRuler: {
        states: ["off", "horizontal", "vertical", "loupeOff"],
        gatedBy: [{ flag: "image-inspect" }],
      },
      inspectRun: { states: ["horizontal", "vertical"], gatedBy: [{ flag: "image-inspect" }] },
      measure: { states: ["pinned", "selected"], gatedBy: [{ flag: "image-inspect" }] },
      // The "Select text" tool (`image-text`, NIW2-705): the Tool tab's recognition
      // status, and the image with its recognized words while the tool is active.
      textStatus: {
        states: ["pending", "ready", "noText", "unavailable"],
        gatedBy: [{ flag: "image-text" }],
      },
      // `copied`: the selection stays after Copy text, with the toast "Text copied" and how many
      // lines (the toast lives in the app shell, so the shot shows it, not this area).
      textSelection: { states: ["hover", "selected", "copied"], gatedBy: [{ flag: "image-text" }] },
      // The quiet notice at the stage's bottom-left: `reading` while recognition is pending,
      // `unavailable` when it cannot run on this computer. Never an error dialog.
      textNotice: { states: ["reading", "unavailable"], gatedBy: [{ flag: "image-text" }] },
      // The pill on the stage when a saved shot is reopened in canvas mode: `editable` says
      // the document loaded (fades), `flat` that it could not be read (stays until dismissed),
      // `evicted` that a sync provider has not downloaded it (stays until dismissed).
      reopenNotice: {
        states: ["editable", "flat", "evicted"],
        gatedBy: [{ flag: "image-canvas" }],
      },
      // The redact tool's text targets (NIW2-706, canvas mode): the image while its lines are
      // click targets (a line outlined under the pointer, then hidden), and the Tool tab's hint.
      textHide: {
        states: ["hover", "hidden"],
        gatedBy: [{ flag: "image-text" }, { flag: "image-canvas" }],
      },
      textHideHint: {
        states: ["pending", "ready"],
        gatedBy: [{ flag: "image-text" }, { flag: "image-canvas" }],
      },
      beautify: { states: ["default"] },
    },
  },
  editorCapture: {
    kind: "route",
    route: ROUTES.editorCapture,
    areas: {
      page: { states: ["fresh"] },
    },
  },
  screenshotEditor: { kind: "route", route: ROUTES.screenshotEditor, redirect: true },
  videoEditor: { kind: "route", route: ROUTES.videoEditor, redirect: true },
  shortcuts: {
    kind: "route",
    route: ROUTES.shortcuts,
    areas: {
      page: { states: ["default"] },
      list: { states: ["default", "conflict"] },
    },
  },
  cloud: {
    kind: "route",
    route: ROUTES.cloud,
    areas: {
      page: { states: ["signedOut", "signedIn", "loading"] },
      saveMode: {
        states: ["localOnly", "cloud", "automaticDisabled", "legacyAutomatic"],
        gatedBy: [{ setting: "uploadMode" }, { flag: "cloud-uploads" }],
      },
      account: {
        states: ["signedOut", "unknown", "signedIn"],
        gatedBy: [{ account: "signed-out" }, { account: "signed-in" }],
      },
      usage: {
        states: ["shown", "stale", "unavailable", "noCap"],
        gatedBy: [{ account: "cloud" }],
      },
    },
  },
  signIn: {
    kind: "route",
    route: ROUTES.signIn,
    areas: {
      page: { states: ["signIn", "signUp", "waiting"] },
      card: { states: ["signIn", "signUp", "waiting"] },
      emailForm: { states: ["signIn", "signUp", "filled"] },
      error: { states: ["wrongCredentials", "invalidCode", "network"] },
      codeForm: { states: ["empty", "filled"] },
      // Which server this signs in to, with the link to change it (features/server-profiles).
      server: { states: ["kaipuCloud", "custom"] },
    },
  },
  settings: { kind: "route", route: ROUTES.settings, redirect: true },
  settingsGeneral: {
    kind: "route",
    route: "/settings/general",
    areas: {
      page: { states: ["default"] },
      language: { states: ["default"] },
      // Dark only: the light theme is out of the catalog's scope (spec, non-goals).
      theme: { states: ["dark"] },
      account: { states: ["default"] },
    },
  },
  settingsPermissions: {
    kind: "route",
    route: "/settings/permissions",
    areas: {
      page: { states: ["allGranted", "missing"] },
      permissions: {
        states: ["allGranted", "missing"],
        gatedBy: [{ permission: "screen" }, { permission: "microphone" }, { permission: "camera" }],
      },
      clickZoom: { states: ["granted", "notGranted"], gatedBy: [{ permission: "accessibility" }] },
    },
  },
  settingsRecordingQuality: {
    kind: "route",
    route: "/settings/recording-quality",
    areas: {
      page: { states: ["default", "overridden"] },
      recordingQuality: { states: ["default", "overridden"] },
      exportQuality: { states: ["default", "overridden"], gatedBy: [{ setting: "exportQuality" }] },
    },
  },
  settingsRecording: {
    kind: "route",
    route: "/settings/recording",
    areas: {
      page: { states: ["default"] },
      options: {
        states: ["default"],
        gatedBy: [
          { setting: "showBarInRecording" },
          { setting: "recordingCountdownSeconds" },
          { setting: "showBrandBadge" },
        ],
      },
    },
  },
  settingsScreenshots: {
    kind: "route",
    route: "/settings/screenshots",
    areas: {
      page: { states: ["default"] },
      options: {
        states: ["preview", "copy"],
        gatedBy: [{ setting: "screenshotAfterCapture" }, { setting: "screenshotCopy" }],
      },
    },
  },
  settingsTranscription: {
    kind: "route",
    route: "/settings/transcription",
    areas: {
      page: { states: ["default"] },
      // The speech model offer. Its look follows the model's state on this machine, and
      // `unavailable` is the engine that cannot run here, whatever the model's own state.
      model: { states: ["missing", "downloading", "ready", "failed", "unavailable"] },
      // The "Transcribe recordings automatically" switch; absent where the engine cannot run.
      autoTranscribe: { states: ["on", "off"] },
    },
  },
  settingsWorkspaces: {
    kind: "route",
    route: "/settings/workspaces",
    areas: {
      page: { states: ["list"] },
      list: { states: ["one", "several", "notConnected"] },
      connections: { states: ["off", "on", "unavailable"] },
      // Behind `workspace-directory` (features/workspace-directory): one "Show on my other machines" row per
      // workspace. `signedOutPublished` is the disabled look with its sign-in helper.
      directory: {
        states: ["off", "on", "signedOutPublished"],
        gatedBy: [{ flag: "workspace-directory" }],
      },
      // This machine's name on the account's list; shown signed in only.
      directoryName: { states: ["default"], gatedBy: [{ flag: "workspace-directory" }] },
      // The "Open one of my workspaces…" button beside New workspace: shown only signed in with
      // at least one directory entry that is not on this machine.
      openFromDirectory: { states: ["default"], gatedBy: [{ flag: "workspace-directory" }] },
    },
  },
  // The dialog behind that button (features/workspace-directory). One row per directory entry; its look follows the
  // entry's verdict, and `alreadyHere` replaces the action whatever the verdict.
  openDirectory: {
    kind: "overlay",
    areas: {
      dialog: { states: ["list", "empty", "failed"], gatedBy: [{ flag: "workspace-directory" }] },
      row: {
        states: [
          "open",
          "installDrive",
          "waitingSync",
          "unsupportedPlatform",
          "chooseCopy",
          "invalid",
          "alreadyHere",
        ],
        gatedBy: [{ flag: "workspace-directory" }],
      },
    },
  },
  settingsApp: {
    kind: "route",
    route: "/settings/app",
    areas: {
      page: { states: ["default"] },
      // Admin accounts only (features/admin-mode); absent for everyone else, which is the default
      // look.
      adminMode: { states: ["on", "restartPending"] },
      // The servers of this computer (features/server-profiles) and its three dialogs.
      server: { states: ["cloudOnly", "several", "unreachable"] },
      serverAdd: {
        states: [
          "empty",
          "checking",
          "found",
          "added",
          "invalidAddress",
          "notKaipu",
          "newerProtocol",
          "noConnection",
          "alreadyAdded",
          "redirected",
        ],
      },
      serverSwitch: { states: ["confirm"] },
      serverRemove: { states: ["confirm", "queuedUploads"] },
      app: { states: ["default"], gatedBy: [{ setting: "showInDock" }] },
      privacy: { states: ["default"] },
      updates: { states: ["idle", "available", "ready"] },
    },
  },
  settingsDeveloper: {
    kind: "route",
    route: "/settings/developer",
    notCapturable: "DEV-only page, absent from a production build",
  },

  // ── Floating windows ──────────────────────────────────────────────────────
  capturePanel: {
    kind: "window",
    window: "capture-panel",
    query: "mode=capture",
    areas: {
      root: { states: ["idle", "recording"] },
      header: { states: ["default"] },
      // Idle only: a take replaces the two rows and the Instant line with the status box.
      entries: { states: ["default"] },
      // The three input tiles: toggles while idle, read-only mid-take.
      switches: {
        states: ["idle", "locked"],
        gatedBy: [
          { recordingSetting: "isMicrophoneEnabled" },
          { recordingSetting: "isSystemAudioEnabled" },
          { recordingSetting: "isCameraEnabled" },
        ],
      },
      recordingStatus: { states: ["recording", "paused", "starting"] },
      stopButton: { states: ["recording"] },
      footer: { states: ["default"] },
    },
  },
  controlBar: {
    kind: "window",
    window: "control-bar",
    query: "window=control-bar",
    areas: {
      bar: { states: ["starting", "recording", "paused", "saving"] },
      mode: { states: ["screen", "window", "frame"] },
      screenshot: { states: ["available"], gatedBy: [{ flag: "capture-while-recording" }] },
      inputs: { states: ["on", "off", "audioUnavailable"] },
    },
  },
  cameraBubble: {
    kind: "window",
    window: "camera-bubble",
    query: "window=camera-bubble",
    areas: {
      root: { states: ["circle", "square", "portrait"], gatedBy: [{ setting: "cameraBubble" }] },
      bubble: { states: ["live", "placeholder"] },
    },
  },
  captureOverlay: {
    kind: "window",
    window: "capture-overlay",
    query: "window=capture-overlay",
    areas: {
      frameBox: { states: ["screenshot", "record"] },
      // One toolbar docked to the work area replaces the action bar, the record widget, the
      // ratio bar and the hint pill (features/screenshot-capture-flow). Screen mode shows one per
      // display. It is one
      // compact row by default; Control alone expands it (NIW2-883). `screenshot`, `record` and
      // `screen` are the compact look, docked at the bottom; `boxAtBottom` is the compact row
      // docked at the top; the `*Expanded` states add the labels, switches and size readout.
      captureWidget: {
        states: [
          "screenshot",
          "record",
          "boxAtBottom",
          "screen",
          "keyToast",
          "counting",
          "screenshotExpanded",
          "recordExpanded",
          "screenExpanded",
        ],
        gatedBy: [
          { recordingSetting: "isMicrophoneEnabled" },
          { recordingSetting: "isSystemAudioEnabled" },
          { recordingSetting: "isCameraEnabled" },
        ],
      },
      // The Microphone and Camera chevrons open the same popovers as the Capture page's cards
      // (NIW2-892), anchored to the widget and flipped above it when it sits at the bottom.
      micPopover: { states: ["open"] },
      cameraPopover: { states: ["open"] },
      // The display badge of Screen mode: number, name, size.
      screenCard: { states: ["default", "highlighted"] },
      windowPicker: { states: ["noWindow", "hovered"] },
    },
  },
  captureToast: {
    kind: "window",
    window: "capture-toast",
    query: "window=capture-toast",
    areas: {
      root: { states: ["saved", "notSaved"] },
      card: {
        states: ["rest", "hover", "copied", "taken"],
        gatedBy: [
          { setting: "screenshotAfterCapture" },
          { setting: "screenshotCopy" },
          { flag: "capture-while-recording" },
        ],
      },
    },
  },
  recordingReady: {
    kind: "window",
    window: "recording-ready",
    query: "window=recording-ready",
    areas: {
      root: { states: ["default"] },
      card: {
        states: ["default", "hover", "cannotEdit"],
        gatedBy: [{ setting: "showRecordingSavedCard" }],
      },
    },
  },
  recordingShade: {
    kind: "window",
    window: "recording-shade",
    query: "window=recording-shade",
    areas: {
      countdown: {
        states: ["area", "fullDisplay"],
        gatedBy: [{ setting: "recordingCountdownSeconds" }],
      },
      areaBorder: { states: ["area"] },
      displayBorder: { states: ["fullDisplay"] },
    },
  },

  // ── Chrome and overlays ───────────────────────────────────────────────────
  shell: {
    kind: "chrome",
    areas: {
      titleBar: { states: ["default", "withSwitcher", "admin"] },
      historyArrows: { states: ["atStart", "canGoBack"] },
      workspaceSwitcher: { states: ["closed", "hint", "notConnected", "locked"] },
      workspaceMenu: { states: ["open"] },
      sidebar: { states: ["rest", "exportBadge", "trashBadge"] },
      statusBar: { states: ["default"] },
      updateBanner: { states: ["ready"] },
      versionBanner: { states: ["soft"] },
      versionOverlay: { states: ["hard"] },
      exportCard: { states: ["progress", "error", "ready"] },
      reconcileDialog: { states: ["scanning", "list", "fixing", "report"] },
      workspaceDialog: { states: ["new", "edit"] },
      // Decision 4: what a delete or a move out of a synced workspace says it does.
      moveSyncedDialog: { states: ["confirm"] },
      // Move to Trash: `move` offers Move to Trash and Delete now; `deleteNow` is the second
      // confirmation before a permanent delete; `cloudCopy` names the cloud copy's delete date.
      trashDialog: { states: ["move", "deleteNow", "cloudCopy"] },
      deleteSyncedWarning: { states: ["shown"] },
      notFound: { states: ["default"] },
      routeError: { states: ["default"] },
      settingsNav: { states: ["default"] },
    },
  },
  onboarding: {
    kind: "overlay",
    areas: {
      root: {
        states: ["welcome", "permissions", "shortcuts", "transcription", "privacy", "done"],
      },
      welcomeStep: { states: ["default"] },
      demo: { states: ["record", "capture", "share", "editor", "workspaces"] },
      permissionsStep: {
        states: ["none", "all"],
        gatedBy: [
          { permission: "screen" },
          { permission: "microphone" },
          { permission: "camera" },
          { permission: "accessibility" },
        ],
      },
      shortcutsStep: { states: ["none", "someTried"] },
      // The offer to install the speech model. The step exists only with an engine that runs here and the default model not installed.
      transcriptionStep: { states: ["offer"] },
      // The step for new users, and the same content as a one-time notice over the app for
      // people who finished before it existed (NIW2-849). Off is the one thing that differs.
      privacyStep: { states: ["on", "off"] },
      privacyNotice: { states: ["default"] },
      doneStep: { states: ["default"] },
    },
  },
} as const satisfies Record<string, ScreenSpec>;

export type ScreenId = keyof typeof UI_MAP;

type AreasOf<S extends ScreenId> = (typeof UI_MAP)[S] extends { areas: infer A } ? A : never;

/** `<screen>.<area>`, e.g. `record.mic`. */
export type AreaId = {
  [S in ScreenId]: `${S}.${keyof AreasOf<S> & string}`;
}[ScreenId];

/** `<screen>.<area>:<state>`, e.g. `record.mic:panelOpen`. */
export type StateId = {
  [S in ScreenId]: {
    [A in keyof AreasOf<S> & string]: AreasOf<S>[A] extends { states: readonly (infer T)[] }
      ? `${S}.${A}:${T & string}`
      : never;
  }[keyof AreasOf<S> & string];
}[ScreenId];

const SCREENS: Readonly<Record<string, ScreenSpec>> = UI_MAP;

function areasOf(screen: ScreenSpec): Areas {
  return "areas" in screen ? screen.areas : {};
}

/** Every declared area id, in declaration order. */
export const ALL_AREA_IDS: readonly AreaId[] = Object.entries(SCREENS).flatMap(([id, screen]) =>
  Object.keys(areasOf(screen)).map((area) => `${id}.${area}` as AreaId),
);

function specOf(id: AreaId): AreaSpec {
  const dot = id.indexOf(".");
  const spec = areasOf(SCREENS[id.slice(0, dot)])[id.slice(dot + 1)];
  return spec;
}

/** The states an area can look like. */
export function areaStates(id: AreaId): readonly string[] {
  return specOf(id).states;
}

/** What an area depends on; empty when it depends on nothing. */
export function areaGates(id: AreaId): readonly Gate[] {
  return specOf(id).gatedBy ?? [];
}
