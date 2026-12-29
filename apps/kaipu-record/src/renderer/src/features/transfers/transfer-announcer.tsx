import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import type { TransferView } from "@shared/types/cloud-transfers";
import { transferFailedCopy, transferStateKey } from "./transfer-copy";
import styles from "./transfer-announcer.module.css";

export function TransferAnnouncer({
  transfers,
}: {
  transfers: readonly TransferView[];
}): React.JSX.Element {
  const t = useTranslations("transfers");
  const [message, setMessage] = useState("");
  const previous = useRef<Map<string, string> | null>(null);

  useEffect(() => {
    const next = new Map<string, string>();
    const changed: string[] = [];
    for (const transfer of transfers) {
      const key =
        transfer.state === "failed"
          ? `${transfer.state}:${transfer.direction}:${transfer.error ?? ""}:${transfer.missingBytes ?? ""}`
          : `${transfer.state}:${transfer.direction}`;
      next.set(transfer.transferId, key);
      if (previous.current !== null && previous.current.get(transfer.transferId) !== key) {
        changed.push(
          transfer.state === "failed"
            ? transferFailedCopy(t, transfer)
            : t(transferStateKey(transfer.state, transfer.direction)),
        );
      }
    }
    previous.current = next;
    if (changed.length > 0) setMessage(changed.join(" · "));
  }, [transfers, t]);

  return (
    <div aria-live="polite" aria-atomic="true" className={styles.srOnly}>
      {message}
    </div>
  );
}
