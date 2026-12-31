import { useCallback, useMemo } from "react";
import type { Translator } from "@kaipu/i18n";
import { useTranslations } from "@kaipu/i18n";
import { reportError } from "@renderer/features/analytics";
import { notifyVaultRefusal } from "@renderer/features/library/vault-errors";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import { dismissToast, showToast } from "@renderer/ui/toast-store";
import type {
  TrashDeleteResult,
  TrashEmptyResult,
  TrashEntry,
  TrashItemOutcome,
  TrashItemRef,
  TrashRestoreOutcome,
  TrashRestoreReason,
  TrashSkipReason,
} from "@shared/types/library-trash";

export interface TrashTarget {
  id: string;
  assetId: string;
  title: string;
}

export const TRASH_SKIP_KEY: Record<TrashSkipReason, string> = {
  evicted: "skipEvicted",
  "shared-companions": "skipSharedCompanions",
  "open-in-editor": "skipOpenInEditor",
  exporting: "skipExporting",
  recording: "skipRecording",
  dragging: "skipDragging",
  uploading: "skipUploading",
  "used-by-project": "skipUsedByProject",
  "not-found": "skipNotFound",
  "foreign-workspace": "skipForeignWorkspace",
  failed: "skipFailed",
};

const RESTORE_KEY: Record<TrashRestoreReason, string> = {
  "already-live": "restoreAlreadyLive",
  evicted: "restoreEvicted",
  "not-found": "restoreNotFound",
  failed: "restoreFailed",
};

type TrashKey = Parameters<Translator<"trash">>[0];

function notifyRestore(t: Translator<"trash">, outcome: TrashRestoreOutcome, title: string): void {
  if (outcome.ok) {
    showToast({
      message: outcome.renamed
        ? t("restoredRenamed", { title, name: outcome.id ?? "" })
        : t("restored", { title }),
      tone: "success",
    });
    return;
  }
  const reason = t(RESTORE_KEY[outcome.reason ?? "failed"] as TrashKey);
  showToast({ message: t("notRestored", { title, reason }) });
}

export function useTrashActions() {
  const t = useTranslations("trash");
  const tLibrary = useTranslations("library");
  const tCommon = useTranslations("common");
  const workspaceId = useOptionalWorkspaces()?.active?.id;

  const currentWorkspace = useCallback(
    (): string | null => window.electronAPI.workspaces?.activeId?.() ?? workspaceId ?? null,
    [workspaceId],
  );

  const refsFor = useCallback(
    (targets: readonly TrashTarget[]): TrashItemRef[] =>
      targets.map((target) => ({
        id: target.id,
        assetId: target.assetId,
        ...(workspaceId ? { workspaceId } : {}),
      })),
    [workspaceId],
  );

  const restoreOne = useCallback(
    async (entryId: string, title: string): Promise<TrashRestoreOutcome | null> => {
      const origin = currentWorkspace();
      try {
        const [outcome] = await window.electronAPI.restoreTrashEntries([entryId]);
        if (origin !== null && currentWorkspace() !== origin) {
          showToast({ message: t("otherWorkspaceTrash", { title }) });
          return null;
        }
        if (outcome) notifyRestore(t, outcome, title);
        return outcome ?? null;
      } catch (error) {
        if (origin !== null && currentWorkspace() !== origin) {
          showToast({ message: t("otherWorkspaceTrash", { title }) });
          return null;
        }
        if (!notifyVaultRefusal(error, tLibrary)) {
          reportError(t("errorRestore"), error, { context: { phase: "trash-restore", entryId } });
        }
        return null;
      }
    },
    [currentWorkspace, t, tLibrary],
  );

  const moveToTrash = useCallback(
    async (targets: readonly TrashTarget[]): Promise<TrashItemOutcome[]> => {
      if (targets.length === 0) return [];
      const origin = currentWorkspace();
      try {
        const outcomes = await window.electronAPI.trashLocalRecordings(refsFor(targets), "trash");
        outcomes.forEach((outcome, index) => {
          const title = targets[index]?.title ?? "";
          if (outcome.ok) {
            let toastId = "";
            toastId = showToast({
              message: t("movedToTrash", { title }),
              detail: t("movedToTrashDetail"),
              action: {
                label: tCommon("undo"),
                onClick: () => {
                  dismissToast(toastId);
                  if (origin !== null && currentWorkspace() !== origin) {
                    showToast({ message: t("otherWorkspaceTrash", { title }) });
                    return;
                  }
                  if (outcome.entryId) void restoreOne(outcome.entryId, title);
                },
              },
              durationMs: 8000,
            });
          } else {
            const reason = t(TRASH_SKIP_KEY[outcome.reason ?? "failed"] as TrashKey);
            showToast({ message: t("notMoved", { title, reason }) });
          }
        });
        return outcomes;
      } catch (error) {
        const first = targets[0]!;
        if (!notifyVaultRefusal(error, tLibrary)) {
          reportError(tLibrary("errorDelete"), error, {
            context: { id: first.id, phase: "trash" },
          });
        }
        return targets.map((target) => ({
          id: target.id,
          assetId: target.assetId,
          ok: false,
          reason: "failed" as const,
        }));
      }
    },
    [currentWorkspace, refsFor, restoreOne, t, tCommon, tLibrary],
  );

  const deleteNow = useCallback(
    async (targets: readonly TrashTarget[]): Promise<TrashItemOutcome[]> => {
      if (targets.length === 0) return [];
      try {
        const outcomes = await window.electronAPI.trashLocalRecordings(
          refsFor(targets),
          "immediate-delete",
        );
        outcomes.forEach((outcome, index) => {
          const title = targets[index]?.title ?? "";
          if (outcome.ok) {
            showToast({ message: t("deletedPermanently", { title }) });
          } else {
            const reason = t(TRASH_SKIP_KEY[outcome.reason ?? "failed"] as TrashKey);
            showToast({ message: t("notDeleted", { title, reason }) });
          }
        });
        return outcomes;
      } catch (error) {
        const first = targets[0]!;
        if (!notifyVaultRefusal(error, tLibrary)) {
          reportError(tLibrary("errorDelete"), error, {
            context: { id: first.id, phase: "delete-now" },
          });
        }
        return targets.map((target) => ({
          id: target.id,
          assetId: target.assetId,
          ok: false,
          reason: "failed" as const,
        }));
      }
    },
    [refsFor, t, tLibrary],
  );

  const restoreEntries = useCallback(
    async (
      entries: readonly Pick<TrashEntry, "entryId" | "title">[],
    ): Promise<TrashRestoreOutcome[]> => {
      if (entries.length === 0) return [];
      const origin = currentWorkspace();
      const notifyOtherWorkspace = (): void => {
        for (const entry of entries) {
          showToast({ message: t("otherWorkspaceTrash", { title: entry.title }) });
        }
      };
      try {
        const outcomes = await window.electronAPI.restoreTrashEntries(
          entries.map((entry) => entry.entryId),
        );
        if (origin !== null && currentWorkspace() !== origin) {
          notifyOtherWorkspace();
          return outcomes;
        }
        outcomes.forEach((outcome, index) => {
          const title = entries[index]?.title ?? "";
          notifyRestore(t, outcome, title);
        });
        return outcomes;
      } catch (error) {
        if (origin !== null && currentWorkspace() !== origin) {
          notifyOtherWorkspace();
          return [];
        }
        if (!notifyVaultRefusal(error, tLibrary)) {
          reportError(t("errorRestore"), error, { context: { phase: "trash-restore" } });
        }
        return [];
      }
    },
    [currentWorkspace, t, tLibrary],
  );

  const deleteEntry = useCallback(
    async (entry: Pick<TrashEntry, "entryId" | "title">): Promise<TrashDeleteResult | null> => {
      const origin = currentWorkspace();
      try {
        const result = await window.electronAPI.deleteTrashEntry(entry.entryId);
        if (origin !== null && currentWorkspace() !== origin) {
          showToast({ message: t("otherWorkspaceTrash", { title: entry.title }) });
          return result;
        }
        if (result.ok) {
          showToast({ message: t("deletedPermanently", { title: entry.title }) });
        } else {
          showToast({
            message:
              result.reason === "unreadable"
                ? t("deleteEntryUnreadable", { title: entry.title })
                : t("deleteEntryNotFound", { title: entry.title }),
          });
        }
        return result;
      } catch (error) {
        if (origin !== null && currentWorkspace() !== origin) {
          showToast({ message: t("otherWorkspaceTrash", { title: entry.title }) });
          return null;
        }
        if (!notifyVaultRefusal(error, tLibrary)) {
          reportError(tLibrary("errorDelete"), error, {
            context: { id: entry.entryId, phase: "trash-delete" },
          });
        }
        return null;
      }
    },
    [currentWorkspace, t, tLibrary],
  );

  const emptyTrash = useCallback(async (): Promise<TrashEmptyResult | null> => {
    try {
      const result = await window.electronAPI.emptyTrash();
      if (result.deleted > 0) {
        showToast({ message: t("emptied", { count: result.deleted }) });
      }
      if (result.skipped > 0) {
        showToast({ message: t("emptiedSkipped", { count: result.skipped }) });
      }
      return result;
    } catch (error) {
      if (!notifyVaultRefusal(error, tLibrary)) {
        reportError(tLibrary("errorDelete"), error, { context: { phase: "trash-empty" } });
      }
      return null;
    }
  }, [t, tLibrary]);

  return useMemo(
    () => ({ moveToTrash, deleteNow, restoreEntries, deleteEntry, emptyTrash }),
    [moveToTrash, deleteNow, restoreEntries, deleteEntry, emptyTrash],
  );
}
