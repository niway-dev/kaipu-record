import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "@kaipu/i18n";
import { TRASH_RETENTION_MS } from "@shared/types/library-trash";
import { calendarDate } from "@renderer/features/library/format";
import { uiArea } from "@renderer/lib/ui-area";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import {
  ModalActions,
  ModalButton,
  ModalIcon,
  ModalName,
  ModalOverlay,
  ModalText,
  ModalTitle,
} from "@kaipu/ui";

interface TrashConfirmDialogProps {
  title: string;
  hasCloudCopy?: boolean;
  onCancel: () => void;
  onMoveToTrash: () => void | Promise<void>;
  onDeleteNow: () => void | Promise<void>;
}

export function TrashConfirmDialog({
  title,
  hasCloudCopy = false,
  onCancel,
  onMoveToTrash,
  onDeleteNow,
}: TrashConfirmDialogProps): React.JSX.Element {
  const t = useTranslations("trash");
  const tLibrary = useTranslations("library");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const synced = useOptionalWorkspaces()?.active?.sync != null;
  const [stage, setStage] = useState<"move" | "deleteNow">("move");
  const [busy, setBusy] = useState(false);

  const run = async (action: () => void | Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const move = stage === "move";
  return (
    <ModalOverlay
      onCancel={() => {
        if (!busy) onCancel();
      }}
      labelledBy="trash-dialog-title"
    >
      <div {...uiArea("shell.trashDialog")}>
        <ModalIcon tone="danger">
          <Trash2 size={20} strokeWidth={1.8} />
        </ModalIcon>
        <ModalTitle id="trash-dialog-title">
          {move ? t("moveTitle") : t("deleteNowTitle")}
        </ModalTitle>
        <ModalText>
          <ModalName>{title || tLibrary("untitled")}</ModalName>{" "}
          {move ? t("moveBody") : t("deleteNowBody")}
        </ModalText>
        {hasCloudCopy && (
          <ModalText>
            {t("cloudCopyDeletedOn", {
              date: calendarDate(move ? Date.now() + TRASH_RETENTION_MS : Date.now(), locale),
            })}
          </ModalText>
        )}
        {synced && (
          <div {...uiArea("shell.deleteSyncedWarning")}>
            <ModalText>{move ? t("moveSyncedWarning") : t("deleteNowSyncedWarning")}</ModalText>
          </div>
        )}
        <ModalActions>
          <ModalButton variant="ghost" onClick={onCancel} disabled={busy}>
            {tCommon("cancel")}
          </ModalButton>
          {move ? (
            <>
              <ModalButton variant="ghost" onClick={() => setStage("deleteNow")} disabled={busy}>
                {t("deleteNow")}
              </ModalButton>
              <ModalButton variant="danger" onClick={() => void run(onMoveToTrash)} disabled={busy}>
                {busy ? t("moving") : t("moveConfirm")}
              </ModalButton>
            </>
          ) : (
            <ModalButton variant="danger" onClick={() => void run(onDeleteNow)} disabled={busy}>
              {busy ? t("deleting") : t("deleteNow")}
            </ModalButton>
          )}
        </ModalActions>
      </div>
    </ModalOverlay>
  );
}
