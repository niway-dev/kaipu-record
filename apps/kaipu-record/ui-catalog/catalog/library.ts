import { catalog, type Part, type Step } from "../types";
import { nc } from "./not-capturable";

const library: Step = { navigate: "/library" };
const OFFLINE = "needs the API; the catalog runs offline";
const listView: Step = {
  click: { area: "library.toolbar", part: { role: "button", name: "List view" } },
};
const gridView: Step = {
  click: { area: "library.toolbar", part: { role: "button", name: "Gallery view" } },
};

/**
 * The Transcribe action of a card (`library.videoCardTranscribe`) or a row
 * (`library.videoRowTranscribe`). It is drawn once the speech model status is read, so a state
 * waits for it. An idle or needs-model button shows only while the card or row is hovered.
 */
const control = (kind: "Card" | "Row") => {
  const area = `library.video${kind}Transcribe` as const;
  const button: Part = { role: "button", name: "Transcribe", exact: true };
  return {
    area,
    present: { waitFor: { area } } satisfies Step,
    hover: { hover: { area } } satisfies Step,
    click: { click: { area, part: button } } satisfies Step,
    running: {
      waitFor: { area, part: { text: "Transcribing 3/12" } },
    } satisfies Step,
    /** Cancels the pinned job and waits for the progress to go, so the next state starts idle. */
    cancel: [
      { click: { area, part: { role: "button", name: "Cancel transcription", exact: true } } },
      { waitFor: { area, part: { role: "status" }, state: "hidden" } },
    ] satisfies Step[],
  };
};
const card = control("Card");
const row = control("Row");
const dialog = "library.transcribeModelDialog" as const;
/** Closes the speech model offer with its own button. */
const closeOffer: Step = {
  click: { area: dialog, part: { role: "button", name: "Not now", exact: true } },
};

/** The Library (`#/library`) over the demo workspace: six recordings, three screenshots, a GIF. */
export const libraryCatalog = catalog(
  "library",
  {
    grid: {
      profile: "default",
      steps: [library],
      demonstrates: [
        "library.page:items",
        "library.toolbar:default",
        "library.sortMenu:closed",
        "library.kindFilter:all",
        "library.storageFilter:all",
        "library.favoriteFilter:all",
        "library.tagFilter:tags",
        "library.grid:items",
        "library.videoCard:recording",
      ],
      gates: [
        { account: "cloud", side: "signed-out" },
        { flag: "library-sweep", side: "off" },
        { flag: "cloud-uploads", side: "off" },
      ],
    },
    "grid@min": {
      profile: "default",
      window: "main-min",
      steps: [library],
      demonstrates: ["library.page:items", "library.grid:items"],
    },
    "cloud-flag-off": {
      profile: "default",
      how: "Open the Library with cloud-uploads off (the default): no cloud quota, transfer button or transfer line appears, exactly as before the feature.",
      steps: [library],
      demonstrates: ["library.page:items", "library.grid:items", "library.videoCard:recording"],
      gates: [
        { flag: "cloud-uploads", side: "off" },
        { account: "cloud", side: "signed-out" },
      ],
    },
    "favorite-card": {
      profile: "favorites",
      how: "With “Release demo” starred, open the Library: its card carries the star badge and the Favourites chip is available.",
      steps: [library],
      demonstrates: ["library.videoCard:favorite", "library.favoriteFilter:all"],
      crops: { "library.videoCard": { hasText: "Release demo" } },
    },
    "favorite-filter": {
      profile: "favorites",
      how: "With two items starred, click the Favourites chip: only those items remain.",
      steps: [
        library,
        {
          click: {
            area: "library.favoriteFilter",
            part: { text: "Favourites (" },
          },
        },
      ],
      demonstrates: ["library.favoriteFilter:favorites", "library.grid:items"],
    },
    "card-screenshot": {
      profile: "default",
      steps: [library],
      demonstrates: ["library.videoCard:screenshot"],
      crops: { "library.videoCard": { hasText: "Settings page" } },
    },
    "card-webcam": {
      profile: "default",
      how: "Open the Library: “Release demo” has a webcam track, so its thumbnail is redrawn with the bubble once the app has composited it. The shot waits for that.",
      steps: [
        library,
        // The composite is written in the background; `done` is stamped once the vault has it.
        {
          waitFor: {
            area: "library.videoCard",
            part: { css: '[data-webcam-thumbnail="done"] img[src*="?v="]' },
          },
          timeoutMs: 30_000,
        },
        // Below the fold at the catalog's window size: a crop is clipped to the window.
        { scrollTo: { area: "library.videoCard", hasText: "Release demo" } },
      ],
      demonstrates: ["library.videoCard:webcam"],
      embedsScreen: true,
      crops: { "library.videoCard": { hasText: "Release demo" } },
    },
    "card-gif": {
      profile: "default",
      steps: [library, { scrollTo: { area: "library.videoCard", hasText: "Loop preview" } }],
      demonstrates: ["library.videoCard:gif"],
      crops: { "library.videoCard": { hasText: "Loop preview" } },
    },
    "sort-menu": {
      profile: "default",
      steps: [library, { click: { area: "library.sortMenu", part: { css: "button" } } }],
      demonstrates: ["library.sortMenu:open", "library.sortOptions:open"],
      after: [{ press: "Escape", on: "main" }],
    },
    recordings: {
      profile: "default",
      steps: [library, { click: { area: "library.kindFilter", part: { text: "Recordings (" } } }],
      demonstrates: ["library.kindFilter:recordings"],
    },
    screenshots: {
      profile: "default",
      steps: [library, { click: { area: "library.kindFilter", part: { text: "Screenshots (" } } }],
      demonstrates: ["library.kindFilter:screenshots"],
    },
    local: {
      profile: "default",
      steps: [library, { click: { area: "library.storageFilter", part: { text: "Local" } } }],
      demonstrates: ["library.storageFilter:local"],
      gates: [{ account: "cloud", side: "signed-out" }],
    },
    cloud: {
      profile: "default",
      how: "Pick the Cloud storage filter while signed out: nothing matches.",
      steps: [library, { click: { area: "library.storageFilter", part: { text: "Cloud" } } }],
      demonstrates: [
        "library.storageFilter:cloud",
        "library.page:noMatch",
        "library.emptyState:noMatch",
      ],
      gates: [{ account: "cloud", side: "signed-out" }],
    },
    list: {
      profile: "default",
      steps: [library, listView],
      demonstrates: ["library.list:items", "library.videoRow:recording"],
      crops: { "library.videoRow": { hasText: "Release demo" } },
      after: [gridView],
    },
    "row-screenshot": {
      profile: "default",
      steps: [library, listView],
      demonstrates: ["library.videoRow:screenshot"],
      crops: { "library.videoRow": { hasText: "Settings page" } },
      after: [gridView],
    },
    "card-transcribe-needs-model": {
      profile: "transcription-missing",
      how: "With the speech model pinned as not installed, rest the pointer on the first recording's card: its Transcribe button shows. A click opens the download offer.",
      steps: [library, card.present, card.hover],
      demonstrates: ["library.videoCardTranscribe:needsModel"],
      keepPointer: true,
    },
    "card-transcribe-ready": {
      profile: "transcription-ready",
      how: "With the speech model pinned as installed, rest the pointer on the first recording's card: its Transcribe button shows.",
      steps: [library, card.present, card.hover],
      demonstrates: ["library.videoCardTranscribe:ready"],
      keepPointer: true,
    },
    "card-transcribe-running": {
      profile: "transcription-job-running",
      how: "With a job pinned at 3 of 12 parts (no engine runs), click Transcribe on the first recording's card: the card shows “Transcribing 3/12” and a Cancel button. The state cancels the job afterwards.",
      steps: [library, card.present, card.click, card.running],
      demonstrates: ["library.videoCardTranscribe:running"],
      crops: { "library.videoCardTranscribe": { hasText: "Transcribing" } },
      after: card.cancel,
    },
    "card-transcribe-done": {
      profile: "transcription-transcripts",
      how: "With transcript files beside four recordings (the badge follows the file, so the unreadable “Team notes” and the stale “Onboarding flow” carry it too), the crop shows one of the Transcribed cards.",
      steps: [library, { waitFor: { area: card.area, part: { text: "Transcribed" } } }],
      demonstrates: ["library.videoCardTranscribe:done"],
      crops: { "library.videoCardTranscribe": { hasText: "Transcribed" } },
    },
    "row-transcribe-needs-model": {
      profile: "transcription-missing",
      how: "With the speech model pinned as not installed, switch to the list and rest the pointer on the first recording's row: its Transcribe button shows.",
      steps: [library, listView, row.present, row.hover],
      demonstrates: ["library.videoRowTranscribe:needsModel"],
      keepPointer: true,
      after: [gridView],
    },
    "row-transcribe-ready": {
      profile: "transcription-ready",
      how: "With the speech model pinned as installed, switch to the list and rest the pointer on the first recording's row: its Transcribe button shows.",
      steps: [library, listView, row.present, row.hover],
      demonstrates: ["library.videoRowTranscribe:ready"],
      keepPointer: true,
      after: [gridView],
    },
    "row-transcribe-running": {
      profile: "transcription-job-running",
      how: "With a job pinned at 3 of 12 parts (no engine runs), switch to the list and click Transcribe on the first recording's row: the row shows “Transcribing 3/12” and a Cancel button. The state cancels the job afterwards.",
      steps: [library, listView, row.present, row.click, row.running],
      demonstrates: ["library.videoRowTranscribe:running"],
      crops: { "library.videoRowTranscribe": { hasText: "Transcribing" } },
      after: [...row.cancel, gridView],
    },
    "row-transcribe-done": {
      profile: "transcription-transcripts",
      how: "With transcript files beside four recordings, switch to the list: all four rows show the Transcribed badge (it follows the file, so the unreadable “Team notes” and the stale “Onboarding flow” carry it too).",
      steps: [library, listView, { waitFor: { area: row.area, part: { text: "Transcribed" } } }],
      demonstrates: ["library.videoRowTranscribe:done"],
      crops: { "library.videoRowTranscribe": { hasText: "Transcribed" } },
      after: [gridView],
    },
    "transcribe-model-dialog": {
      profile: "transcription-missing",
      how: "With the speech model pinned as not installed, click Transcribe on the first recording's card: the dialog offers the download. The state closes it with Not now.",
      steps: [library, card.present, card.click],
      demonstrates: ["library.transcribeModelDialog:open"],
      ready: { area: dialog },
      after: [closeOffer, { waitFor: { area: dialog, state: "hidden" } }],
    },
    "tag-panel-item": {
      profile: "default",
      steps: [
        library,
        {
          click: {
            area: "library.videoCard",
            hasText: "Release demo",
            part: { role: "button", name: "Tags" },
          },
        },
      ],
      demonstrates: ["library.tagPanel:item", "library.videoCard:selected"],
      ready: { area: "library.tagPanel" },
      crops: { "library.videoCard": { hasText: "Release demo" } },
      after: [{ press: "Escape", on: "main" }],
    },
    "tag-panel-all": {
      profile: "default",
      steps: [
        library,
        { click: { area: "library.tagFilter", part: { role: "button", name: "Manage tags" } } },
      ],
      demonstrates: ["library.tagPanel:all"],
      ready: { area: "library.tagPanel" },
      after: [{ press: "Escape", on: "main" }],
    },
    "row-selected": {
      profile: "default",
      steps: [
        library,
        listView,
        {
          click: {
            area: "library.videoRow",
            hasText: "Release demo",
            part: { role: "button", name: "Tags" },
          },
        },
      ],
      demonstrates: ["library.videoRow:selected"],
      ready: { area: "library.tagPanel" },
      crops: { "library.videoRow": { hasText: "Release demo" } },
      after: [{ press: "Escape", on: "main" }, gridView],
    },
    selecting: {
      profile: "default",
      steps: [
        library,
        { click: { area: "library.page", part: { role: "button", name: "Select" } } },
        { click: { area: "library.videoCard", hasText: "Team notes", part: { role: "checkbox" } } },
      ],
      demonstrates: ["library.selectionBar:selecting"],
      after: [
        { click: { area: "library.page", part: { role: "button", name: "Done", exact: true } } },
      ],
    },
    "no-match": {
      profile: "default",
      steps: [library, { fill: { area: "library.toolbar", part: { css: "input" } }, value: "zzz" }],
      demonstrates: ["library.page:noMatch", "library.emptyState:noMatch"],
    },
    empty: {
      profile: "empty",
      steps: [library],
      demonstrates: ["library.page:empty", "library.emptyState:empty", "library.tagFilter:noTags"],
    },
    "reconcile-fixable": {
      profile: "reconcile-fixable",
      steps: [library],
      demonstrates: ["library.reconcileBanner:fixable"],
    },
    "reconcile-attention": {
      profile: "reconcile-attention",
      steps: [library],
      demonstrates: ["library.reconcileBanner:attention"],
    },
    "workspace-not-connected": {
      profile: "disconnected",
      steps: [library],
      demonstrates: ["library.workspaceNotice:notConnected"],
    },
    error: {
      profile: "default",
      how: "Make the workspace folder unreadable (`chmod 000`) and open the Library again: listing it fails, as with an unreachable drive.",
      steps: [
        { action: "lockVault" },
        { navigate: "/settings/general" },
        { navigate: "/library" },
        { waitFor: { area: "library.emptyState", part: { text: "Retry" } } },
      ],
      demonstrates: ["library.page:error", "library.emptyState:error"],
      ready: { area: "library.emptyState" },
      after: [{ action: "unlockVault" }],
    },
    "trash-moved": {
      profile: "default",
      how: "Press Delete on “Release demo”, choose Move to Trash in the dialog: the item leaves the Library and a toast offers Undo.",
      steps: [
        library,
        {
          click: {
            area: "library.videoCard",
            hasText: "Release demo",
            part: { role: "button", name: "Delete", exact: true },
          },
        },
        {
          click: {
            area: "shell.trashDialog",
            part: { role: "button", name: "Move to Trash", exact: true },
          },
        },
        {
          waitFor: {
            area: "library.grid",
            part: { text: "Release demo" },
            state: "hidden",
          },
        },
      ],
      demonstrates: ["library.page:items", "library.grid:items"],
      ready: { area: "library.grid" },
      keepToasts: true,
      timeoutMs: 30_000,
      after: [{ action: "restoreVault" }, { waitMs: 8300 }],
    },
    "sweep-nudge": {
      profile: "library-sweep-old",
      how: "With library-sweep on and three captures older than 30 days, open the Library: the Sweep button carries the count and the monthly nudge appears bottom right.",
      steps: [library],
      demonstrates: ["library.sweepButton:count", "library.sweepNudge:visible"],
      gates: [
        { flag: "library-sweep", side: "on" },
        { flag: "cloud-uploads", side: "off" },
      ],
    },
    "sweep-button-zero": {
      profile: "library-sweep",
      how: "With library-sweep on and no capture older than 30 days, the Sweep button shows its check and no nudge appears.",
      steps: [library],
      demonstrates: ["library.sweepButton:zero"],
      gates: [{ flag: "library-sweep", side: "on" }],
    },
    "sweep-intro": {
      profile: "library-sweep-old",
      how: "Click Sweep in the Library toolbar: the intro card counts the captures by age filter and explains the four gestures.",
      steps: [library, { click: { area: "library.sweepButton" } }],
      demonstrates: [
        "library.sweep:intro",
        "library.sweepLeft:default",
        "library.sweepRight:default",
      ],
      gates: [
        { flag: "library-sweep", side: "on" },
        { flag: "cloud-uploads", side: "off" },
      ],
      after: [{ press: "Escape", on: "main" }],
    },
    "sweep-deck": {
      profile: "library-sweep-old",
      how: "Open Sweep and press Start sweeping: the oldest of the three captures sits on top, with the side zones, progress, Cloud strip (off) and actions.",
      steps: [
        library,
        { click: { area: "library.sweepButton" } },
        { click: { area: "library.sweep", part: { role: "button", name: "Start sweeping" } } },
        { waitFor: { area: "library.sweep", part: { role: "button", name: "Keep", exact: true } } },
      ],
      demonstrates: [
        "library.sweep:deck",
        "library.sweepLeft:default",
        "library.sweepRight:default",
      ],
      gates: [
        { flag: "library-sweep", side: "on" },
        { flag: "cloud-uploads", side: "off" },
      ],
      after: [{ press: "Escape", on: "main" }],
    },
    "sweep-inspect": {
      profile: "library-sweep-old",
      how: "In the deck press Space: the top card opens Inspect with its preview and Type, Captured, Size, Workspace and From rows.",
      steps: [
        library,
        { click: { area: "library.sweepButton" } },
        { click: { area: "library.sweep", part: { role: "button", name: "Start sweeping" } } },
        { waitFor: { area: "library.sweep", part: { role: "button", name: "Keep", exact: true } } },
        { press: "Space", on: "main" },
      ],
      demonstrates: ["library.sweepInspect:open"],
      gates: [{ flag: "library-sweep", side: "on" }],
      after: [
        { press: "Escape", on: "main" },
        { press: "Escape", on: "main" },
      ],
    },
    "sweep-cloud-sheet": {
      profile: "library-sweep-cloud",
      how: "With cloud-uploads on and signed out, press ↑ in Sweep: the sheet offers Sign in and upload or Just mark as favourite, and the session stays open.",
      steps: [
        library,
        { click: { area: "library.sweepButton" } },
        { click: { area: "library.sweep", part: { role: "button", name: "Start sweeping" } } },
        { waitFor: { area: "library.sweep", part: { role: "button", name: "Keep", exact: true } } },
        { press: "ArrowUp", on: "main" },
      ],
      demonstrates: ["library.sweepCloudSheet:signed-out"],
      ready: { area: "library.sweepCloudSheet" },
      gates: [
        { flag: "library-sweep", side: "on" },
        { flag: "cloud-uploads", side: "on" },
        { account: "cloud", side: "signed-out" },
      ],
      after: [
        { press: "Escape", on: "main" },
        { press: "Escape", on: "main" },
      ],
    },
    "sweep-summary": {
      profile: "library-sweep-old",
      how: "Keep all three captures in the deck: the summary shows Kai, the freed bytes, the four counts and Undo last / Done. Then undo every decision so nothing is applied.",
      steps: [
        library,
        { click: { area: "library.sweepButton" } },
        { click: { area: "library.sweep", part: { role: "button", name: "Start sweeping" } } },
        { waitFor: { area: "library.sweep", part: { role: "button", name: "Keep", exact: true } } },
        { press: "ArrowRight", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "2 / 3" } } },
        { press: "ArrowRight", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "3 / 3" } } },
        { press: "ArrowRight", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "All swept!" } } },
      ],
      demonstrates: ["library.sweep:summary"],
      gates: [
        { flag: "library-sweep", side: "on" },
        { flag: "cloud-uploads", side: "off" },
      ],
      after: [
        {
          click: {
            area: "library.sweep",
            part: { role: "button", name: "Undo last", exact: true },
          },
        },
        { click: { area: "library.sweep", part: { role: "button", name: "Undo", exact: true } } },
        { click: { area: "library.sweep", part: { role: "button", name: "Undo", exact: true } } },
        { press: "Escape", on: "main" },
      ],
    },
    "sweep-free-now": {
      profile: "library-sweep-old",
      how: "Trash one capture and keep the other two, then press Free it now on the summary: the confirmation names the batch's Trash items before deleting them now. The state cancels and undoes every decision.",
      steps: [
        library,
        { click: { area: "library.sweepButton" } },
        { click: { area: "library.sweep", part: { role: "button", name: "Start sweeping" } } },
        { waitFor: { area: "library.sweep", part: { role: "button", name: "Keep", exact: true } } },
        { press: "ArrowLeft", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "2 / 3" } } },
        { press: "ArrowRight", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "3 / 3" } } },
        { press: "ArrowRight", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "All swept!" } } },
        {
          click: {
            area: "library.sweep",
            part: { role: "button", name: "Free it now", exact: true },
          },
        },
      ],
      demonstrates: ["library.sweepFreeNowDialog:confirm"],
      ready: { area: "library.sweepFreeNowDialog" },
      gates: [{ flag: "library-sweep", side: "on" }],
      after: [
        { press: "Escape", on: "main" },
        {
          click: {
            area: "library.sweep",
            part: { role: "button", name: "Undo last", exact: true },
          },
        },
        { click: { area: "library.sweep", part: { role: "button", name: "Undo", exact: true } } },
        { click: { area: "library.sweep", part: { role: "button", name: "Undo", exact: true } } },
        { press: "Escape", on: "main" },
      ],
    },
    "sweep-toast": {
      profile: "library-sweep-old",
      how: "Trash one capture and keep the other two, then press Done: Sweep applies, closes, and the Library toast reports the counts with Undo all and Open Trash. Closing it finalizes the batch and the vault is restored.",
      steps: [
        library,
        { click: { area: "library.sweepButton" } },
        { click: { area: "library.sweep", part: { role: "button", name: "Start sweeping" } } },
        { waitFor: { area: "library.sweep", part: { role: "button", name: "Keep", exact: true } } },
        { press: "ArrowLeft", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "2 / 3" } } },
        { press: "ArrowRight", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "3 / 3" } } },
        { press: "ArrowRight", on: "main" },
        { waitFor: { area: "library.sweep", part: { text: "All swept!" } } },
        { click: { area: "library.sweep", part: { role: "button", name: "Done", exact: true } } },
      ],
      demonstrates: ["library.sweepToast:finished"],
      ready: { area: "library.sweepToast" },
      keepToasts: true,
      gates: [{ flag: "library-sweep", side: "on" }],
      after: [
        {
          click: {
            area: "library.sweepToast",
            part: { role: "button", name: "Close", exact: true },
          },
        },
        { waitFor: { area: "library.sweepToast", state: "hidden" } },
        { action: "restoreVault" },
        { action: "reloadMain" },
      ],
    },
  },
  {
    notCapturable: {
      "library.page:loading": nc("transient", "a transient state while the vault is listed"),
      "library.emptyState:loading": nc("transient", "a transient state while the vault is listed"),
      "library.folderStatus:checking": nc(
        "needsSetup",
        "needs a synced workspace whose provider stalls a listing; the seeded vault is not synced",
      ),
      "library.sharedLibraryHelp:open": nc(
        "needsSetup",
        "needs a synced workspace with cloud folder features on; the seeded vault is not synced",
      ),
      "library.helpLink:visible": nc(
        "needsSetup",
        "needs a synced workspace with cloud folder features on; the seeded vault is not synced",
      ),
      "library.videoCard:cloudOnly": nc(
        "needsApi",
        "needs a cloud-only item; the catalog runs offline",
      ),
      "library.videoCard:notDownloaded": nc(
        "needsSetup",
        "needs a file a sync provider offloaded (SF_DATALESS); the seeded vault is not synced",
      ),
      "library.videoRow:notDownloaded": nc(
        "needsSetup",
        "needs a file a sync provider offloaded (SF_DATALESS); the seeded vault is not synced",
      ),
      "library.videoCard:notInLibrary": nc(
        "needsSetup",
        "needs a file with no record in a synced workspace; the seeded vault is not synced",
      ),
      "library.videoCard:stillCopying": nc(
        "needsSetup",
        "needs a file a sync provider is still delivering; the seeded vault is not synced",
      ),
      "library.videoRow:notInLibrary": nc(
        "needsSetup",
        "needs a file with no record in a synced workspace; the seeded vault is not synced",
      ),
      "library.videoRow:stillCopying": nc(
        "needsSetup",
        "needs a file a sync provider is still delivering; the seeded vault is not synced",
      ),
      "library.evictedDownload:ready": nc(
        "needsSetup",
        "needs a file a sync provider offloaded (SF_DATALESS); the seeded vault is not synced",
      ),
      "library.evictedDownload:downloading": nc(
        "needsSetup",
        "needs an offloaded file whose provider is delivering it; the seeded vault is not synced",
      ),
      "library.evictedDownload:stalled": nc(
        "needsSetup",
        "needs an offloaded file whose download shows no progress for 60 s; not reproducible in the seeded vault",
      ),
      "library.evictedDownload:failed": nc(
        "needsSetup",
        "needs an offloaded file whose read failed; not reproducible in the seeded vault",
      ),
      "library.readyCopyCard:ready": nc(
        "needsSetup",
        "shown only right after an export makes a copy",
      ),
      "library.selectionBar:moving": nc(
        "transient",
        "a transient state while items move between workspaces",
      ),
      "library.quota:loading": nc(
        "needsApi",
        `${OFFLINE}: the quota query needs a signed-in account`,
      ),
      "library.quota:ok": nc("needsApi", `${OFFLINE}: the quota query needs a signed-in account`),
      "library.quota:warning75": nc(
        "needsApi",
        `${OFFLINE}: 75 % of a verified account's quota needs a fake or real storage response`,
      ),
      "library.quota:warning90": nc(
        "needsApi",
        `${OFFLINE}: 90 % of a verified account's quota needs a fake or real storage response`,
      ),
      "library.quota:stale": nc("needsApi", `${OFFLINE}: a stale quota needs a signed-in account`),
      "library.quota:error": nc("needsApi", `${OFFLINE}: an error quota needs a signed-in account`),
      "library.quota:sessionExpired": nc(
        "needsApi",
        `${OFFLINE}: an expired session needs a real signed-in account`,
      ),
      "library.quota:notAvailable": nc(
        "needsApi",
        `${OFFLINE}: a server without the storage endpoint needs the API`,
      ),
      "library.quota:uploadsPaused": nc(
        "needsApi",
        `${OFFLINE}: a paused-uploads response needs the API`,
      ),
      "library.quota:noCap": nc(
        "needsApi",
        `${OFFLINE}: a server with no capacity cap needs the API`,
      ),
      "library.sweepRight:noCap": nc(
        "needsApi",
        `${OFFLINE}: the Cloud strip shows space used only for a server with no capacity cap`,
      ),
      "library.transfersButton:idle": nc(
        "needsApi",
        `${OFFLINE}: the transfer button needs a signed-in account`,
      ),
      "library.transfersButton:active": nc(
        "needsApi",
        `${OFFLINE}: an active-transfer badge needs the queue and an account`,
      ),
      "library.transfersPanel:empty": nc(
        "needsApi",
        `${OFFLINE}: the panel needs a signed-in account`,
      ),
      "library.transfersPanel:queued": nc(
        "needsApi",
        `${OFFLINE}: a queued transfer needs the queue`,
      ),
      "library.transfersPanel:preparing": nc(
        "needsApi",
        `${OFFLINE}: a preparing transfer needs the queue`,
      ),
      "library.transfersPanel:uploading": nc(
        "needsApi",
        `${OFFLINE}: an uploading transfer needs the queue`,
      ),
      "library.transfersPanel:verifying": nc(
        "needsApi",
        `${OFFLINE}: a verifying transfer needs the queue`,
      ),
      "library.transfersPanel:downloading": nc(
        "needsApi",
        `${OFFLINE}: a downloading transfer needs the queue`,
      ),
      "library.transfersPanel:pausedOffline": nc(
        "needsApi",
        `${OFFLINE}: a paused-offline transfer needs the queue`,
      ),
      "library.transfersPanel:pausedAuth": nc(
        "needsApi",
        `${OFFLINE}: a paused-auth transfer needs the queue`,
      ),
      "library.transfersPanel:interrupted": nc(
        "needsApi",
        `${OFFLINE}: an interrupted transfer needs the queue`,
      ),
      "library.transfersPanel:cancelling": nc(
        "needsApi",
        `${OFFLINE}: a cancelling transfer needs the queue`,
      ),
      "library.transfersPanel:failed": nc(
        "needsApi",
        `${OFFLINE}: a failed transfer needs the queue`,
      ),
      "library.transfersPanel:deleting": nc(
        "needsApi",
        `${OFFLINE}: a deleting cloud copy needs the queue`,
      ),
      "library.transferStatus:queued": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:preparing": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:uploading": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:verifying": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:downloading": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:pausedOffline": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:pausedAuth": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:interrupted": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:cancelling": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:failed": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.transferStatus:deleting": nc(
        "needsApi",
        `${OFFLINE}: a transfer line needs the queue`,
      ),
      "library.switchToManualDialog:open": nc(
        "needsApi",
        `${OFFLINE}: the dialog needs a signed-in verified account in Local only mode`,
      ),
      "library.sweepCloudSheet:local-only": nc(
        "needsApi",
        `${OFFLINE}: the Local only sheet needs a signed-in verified account with Cloud off`,
      ),
      "library.sweepCloudSheet:email-unverified": nc(
        "needsApi",
        `${OFFLINE}: the verify sheet needs a signed-in account whose email is not verified`,
      ),
      "library.sweepCloudSheet:tooBig": nc(
        "needsApi",
        `${OFFLINE}: the too-big sheet needs a signed-in account and a file over the Cloud limit`,
      ),
      "library.sweepCloudSheet:overQuota": nc(
        "needsApi",
        `${OFFLINE}: the over-quota sheet needs a signed-in account whose quota is nearly full`,
      ),
      "library.sweepTrashNotice:shown": nc(
        "needsApi",
        `${OFFLINE}: the notice needs a local-and-cloud capture; the catalog runs offline`,
      ),
    },
    oneSided: {
      "library.storageFilter":
        "the cloud side needs a signed-in cloud account; the catalog runs offline",
    },
  },
);
