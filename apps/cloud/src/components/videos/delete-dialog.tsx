import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";

import { useDiscovery } from "@/components/app/discovery-context";
import { kl } from "../auth/auth.stylex";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormMessage } from "@/components/ui/form-message";

/** Deleting here removes the server's copy only, and the words say so. */
export function DeleteDialog({
  open,
  title,
  deleting,
  failed,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  deleting: boolean;
  failed: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("videos");
  const ta = useTranslations("account");
  const { name: server } = useDiscovery();
  return (
    <Dialog
      open={open}
      title={t("deleteTitle")}
      onClose={() => {
        if (!deleting) onCancel();
      }}
      actions={
        <>
          <Button onClick={onCancel} disabled={deleting}>
            {ta("cancel")}
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={deleting}>
            {deleting ? t("deleting") : t("delete")}
          </Button>
        </>
      }
    >
      <p {...stylex.props(s.body)}>{t("deleteBody", { title, server })}</p>
      {failed && <FormMessage tone="error">{t("deleteFailed")}</FormMessage>}
    </Dialog>
  );
}

const s = stylex.create({
  body: {
    margin: 0,
    marginTop: "10px",
    fontSize: "14.5px",
    lineHeight: 1.55,
    color: kl.dim,
    overflowWrap: "anywhere",
  },
});
