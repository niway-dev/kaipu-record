import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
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
  onCancel: () => void;
  onMoveToTrash: () => void | Promise<void>;
  onDeleteNow: () => void | Promise<void>;
}

/**
 * Delete from the Library goes to Kaipu's Trash (features/library-trash, D1): the first step
 * says the item stays 30 days and offers Move to Trash; Delete now is permanent and asks again
 * inside this dialog before calling it, because main's `immediate-delete` has no confirmation.
 */
export function TrashConfirmDialog({
  title,
  onCancel,
  onMoveToTrash,
  onDeleteNow,
}: TrashConfirmDialogProps): React.JSX.Element {
  const t = useTranslations("trash");
  const tLibrary = useTranslations("library");
  const tCommon = useTranslations("common");
  // In a synced workspace the files live in the provider's folder: moving them to the Trash
  // removes them from every Mac's Library at once, but the files still take up provider space
  // until they are purged or deleted now. Always on, whatever the flag.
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
        {synced && (
          <div {...uiArea("shell.deleteSyncedWarning")}>
            <ModalText>{t("moveSyncedWarning")}</ModalText>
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
