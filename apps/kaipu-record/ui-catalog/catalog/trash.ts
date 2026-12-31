import { catalog, type Step } from "../types";
import { nc } from "./not-capturable";

const trashPage: Step = { navigate: "/trash" };

/** Kaipu's own Trash (`#/trash`): what Delete moved here waits 30 days, then is purged. */
export const trash = catalog(
  "trash",
  {
    items: {
      profile: "trash",
      how: "The seeded vault already holds three trashed items (a recording, a screenshot and a GIF) with different days left.",
      steps: [trashPage],
      demonstrates: ["trash.page:items", "trash.header:items", "trash.grid:items"],
    },
    "cloud-copy": {
      profile: "trash",
      how: "Open the Trash: “Old walkthrough” also has a cloud copy, so its card says the cloud copy is deleted too with the purge date.",
      steps: [trashPage],
      demonstrates: ["trash.page:items", "trash.grid:items"],
      ready: { area: "trash.grid" },
      crops: { "trash.grid": { hasText: "Old walkthrough" } },
    },
    empty: {
      profile: "empty",
      steps: [trashPage],
      demonstrates: ["trash.page:empty", "trash.header:empty", "trash.emptyState:empty"],
    },
    "confirm-delete-now": {
      profile: "trash",
      how: "Open the Trash and press Delete now on the first item: the dialog asks before the permanent delete.",
      steps: [
        trashPage,
        {
          click: {
            area: "trash.grid",
            part: { role: "button", name: "Delete now", exact: true },
          },
        },
      ],
      demonstrates: ["trash.confirmDialog:deleteNow"],
      ready: { area: "trash.confirmDialog" },
      after: [{ press: "Escape", on: "main" }],
    },
    "confirm-empty-trash": {
      profile: "trash",
      how: "Open the Trash and press Empty Trash: the dialog asks before deleting every item.",
      steps: [
        trashPage,
        {
          click: {
            area: "trash.header",
            part: { role: "button", name: "Empty Trash", exact: true },
          },
        },
      ],
      demonstrates: ["trash.confirmDialog:emptyTrash"],
      ready: { area: "trash.confirmDialog" },
      after: [{ press: "Escape", on: "main" }],
    },
  },
  {
    notCapturable: {
      "trash.page:loading": nc("transient", "a transient state while the Trash is listed"),
      "trash.grid:elsewhere": nc(
        "needsApi",
        "needs an account signed in that is not the one that uploaded the copy; the catalog runs signed out",
      ),
      "trash.emptyState:loading": nc("transient", "a transient state while the Trash is listed"),
      "trash.page:error": nc(
        "inducedFailure",
        "drawn when main rejects the Trash listing; the seeded vault cannot make the call fail",
      ),
      "trash.emptyState:error": nc(
        "inducedFailure",
        "drawn when main rejects the Trash listing; the seeded vault cannot make the call fail",
      ),
    },
  },
);
