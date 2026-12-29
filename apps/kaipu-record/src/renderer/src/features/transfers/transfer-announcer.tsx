import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import type { TransferView } from "@shared/types/cloud-transfers";
import { transferFailedCopy, transferStateKey } from "./transfer-copy";
import styles from "./transfer-announcer.module.css";

export function TransferAnnouncer({
  transfers,
  ready,
}: {
  transfers: readonly TransferView[];
  ready: boolean;
}): React.JSX.Element {
  const t = useTranslations("transfers");
  const [message, setMessage] = useState<{ text: string; nonce: number }>({
    text: "",
    nonce: 0,
  });
  const previous = useRef<Map<string, string> | null>(null);

  useEffect(() => {
    if (!ready) {
      previous.current = null;
      setMessage((prev) => (prev.text === "" ? prev : { text: "", nonce: prev.nonce }));
      return;
    }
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
    if (changed.length > 0) {
      const text = changed.join(" · ");
      setMessage((prev) => ({ text, nonce: prev.nonce + 1 }));
    }
  }, [transfers, ready, t]);

  return (
    <div aria-live="polite" aria-atomic="true" className={styles.srOnly}>
      <span key={message.nonce}>{message.text}</span>
    </div>
  );
}
