import { useState } from "react";
import { CloudUpload } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { uiArea } from "@renderer/lib/ui-area";
import {
  ModalActions,
  ModalButton,
  ModalIcon,
  ModalOverlay,
  ModalText,
  ModalTitle,
} from "@kaipu/ui";

export interface SwitchToManualDialogProps {
  onCancel(): void;
  onConfirm(): void | Promise<void>;
}

/** Offered from a local item's detail page in Local only mode; never switches silently. */
export function SwitchToManualDialog({
  onCancel,
  onConfirm,
}: SwitchToManualDialogProps): React.JSX.Element {
  const t = useTranslations("transfers");
  const [busy, setBusy] = useState(false);
  const confirm = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalOverlay
      onCancel={() => {
        if (!busy) onCancel();
      }}
      labelledBy="switch-manual-title"
    >
      <div {...uiArea("library.switchToManualDialog")}>
        <ModalIcon tone="accent">
          <CloudUpload size={20} strokeWidth={1.8} />
        </ModalIcon>
        <ModalTitle id="switch-manual-title">{t("switchManualTitle")}</ModalTitle>
        <ModalText>{t("switchManualBody")}</ModalText>
        <ModalActions>
          <ModalButton variant="ghost" onClick={onCancel} disabled={busy}>
            {t("cancel")}
          </ModalButton>
          <ModalButton variant="primary" onClick={() => void confirm()} disabled={busy}>
            {t("switchManualConfirm")}
          </ModalButton>
        </ModalActions>
      </div>
    </ModalOverlay>
  );
}
