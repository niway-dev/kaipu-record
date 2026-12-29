import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import type { CloudReadiness } from "@shared/cloud-transfers-selectors";
import {
  CLOUD_MAX_SCREENSHOT_BYTES,
  CLOUD_MAX_VIDEO_BYTES,
} from "@shared/cloud-transfers-selectors";
import { formatSize } from "@renderer/features/library/format";
import { useAuthStatus } from "@renderer/features/auth/use-auth-status";
import { uiArea } from "@renderer/lib/ui-area";
import styles from "./sweep-overlay.module.css";

export type SweepSheetMode =
  | "local-only"
  | "signed-out"
  | "email-unverified"
  | "too-big"
  | "over-quota"
  | "paused"
  | "not-available";

export interface SweepCloudSheetProps {
  mode: SweepSheetMode;
  kind: "recording" | "screenshot" | "gif";
  missingBytes?: number;
  readiness: CloudReadiness;
  onClose(): void;
  onDecide(action: "cloud" | "favoriteOnly"): void;
  onSwitchManual(): Promise<boolean>;
  onRefreshQuota(): void;
}

export function SweepCloudSheet({
  mode,
  kind,
  missingBytes,
  readiness,
  onClose,
  onDecide,
  onSwitchManual,
  onRefreshQuota,
}: SweepCloudSheetProps): React.JSX.Element {
  const t = useTranslations("sweep");
  const titleId = useId();
  const auth = useAuthStatus();
  const primaryRef = useRef<HTMLButtonElement>(null);
  const activeRef = useRef(true);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState<"idle" | "sending" | "sent" | "failed">("idle");

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  useEffect(() => {
    primaryRef.current?.focus();
  }, [mode]);

  const closeSheet = (): void => {
    activeRef.current = false;
    onClose();
  };

  const signedIn = auth.status.kind === "signed-in";
  const ready = signedIn && readiness === "ready";

  let title = t("sheetTitleLocal");
  let eyebrow = t("sheetEyebrowLocal");
  let body = t("sheetBodyLocal");
  const actions: React.ReactNode[] = [];

  const favourite = (
    <button
      type="button"
      className={styles.sheetSecondary}
      onClick={() => onDecide("favoriteOnly")}
    >
      {t("sheetJustFavourite")}
    </button>
  );
  const cancel = (
    <button type="button" className={styles.sheetSecondary} onClick={closeSheet}>
      {t("sheetCancel")}
    </button>
  );

  if (ready && (mode === "signed-out" || mode === "email-unverified")) {
    title = t("sheetTitleReady");
    eyebrow = t("sheetEyebrowLocal");
    body = t("sheetBodyReady");
    actions.push(
      <button
        key="upload"
        ref={primaryRef}
        type="button"
        className={styles.sheetPrimary}
        onClick={() => onDecide("cloud")}
      >
        {t("sheetUploadNow")}
      </button>,
      <span key="favourite" className={styles.sheetSlot}>
        {favourite}
      </span>,
      <span key="cancel" className={styles.sheetSlot}>
        {cancel}
      </span>,
    );
  } else if (mode === "local-only") {
    actions.push(
      <button
        key="turn-on"
        ref={primaryRef}
        type="button"
        className={styles.sheetPrimary}
        disabled={busy}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          void onSwitchManual()
            .then((ok) => {
              if (ok && activeRef.current) onDecide("cloud");
            })
            .finally(() => {
              if (activeRef.current) setBusy(false);
            });
        }}
      >
        {busy ? t("sheetSending") : t("sheetTurnOn")}
      </button>,
      <span key="favourite" className={styles.sheetSlot}>
        {favourite}
      </span>,
      <span key="cancel" className={styles.sheetSlot}>
        {cancel}
      </span>,
    );
  } else if (mode === "signed-out") {
    title = t("sheetTitleSignedOut");
    eyebrow = t("sheetEyebrowSignedOut");
    body = signedIn ? t("sheetCheckingCloud") : t("sheetBodySignedOut");
    if (auth.phase === "waiting" && !signedIn) {
      body = t("sheetWaiting");
      actions.push(
        <button
          key="again"
          ref={primaryRef}
          type="button"
          className={styles.sheetPrimary}
          onClick={() => void auth.startBrowserSignIn("sign-in")}
        >
          {t("sheetOpenAgain")}
        </button>,
        <span key="favourite" className={styles.sheetSlot}>
          {favourite}
        </span>,
        <button
          key="cancel"
          type="button"
          className={styles.sheetSecondary}
          onClick={() => void auth.cancelBrowserSignIn()}
        >
          {t("sheetCancel")}
        </button>,
      );
    } else if (signedIn) {
      actions.push(
        <button
          key="refresh"
          ref={primaryRef}
          type="button"
          className={styles.sheetPrimary}
          onClick={onRefreshQuota}
        >
          {t("sheetRefresh")}
        </button>,
        <span key="favourite" className={styles.sheetSlot}>
          {favourite}
        </span>,
        <span key="cancel" className={styles.sheetSlot}>
          {cancel}
        </span>,
      );
    } else {
      actions.push(
        <button
          key="sign-in"
          ref={primaryRef}
          type="button"
          className={styles.sheetPrimary}
          onClick={() => void auth.startBrowserSignIn("sign-in")}
        >
          {t("sheetSignIn")}
        </button>,
        <span key="favourite" className={styles.sheetSlot}>
          {favourite}
        </span>,
        <span key="cancel" className={styles.sheetSlot}>
          {cancel}
        </span>,
      );
    }
  } else if (mode === "email-unverified") {
    title = t("sheetTitleUnverified");
    eyebrow = t("sheetEyebrowUnverified");
    body = t("sheetBodyUnverified");
    const sent =
      email === "sent" ||
      (auth.status.kind === "signed-in" && Boolean(auth.status.verificationEmailSentAt));
    actions.push(
      <button
        key="verify"
        ref={primaryRef}
        type="button"
        className={styles.sheetPrimary}
        disabled={email === "sending"}
        onClick={() => {
          if (sent) {
            onRefreshQuota();
            return;
          }
          setEmail("sending");
          void window.electronAPI
            .resendVerificationEmail()
            .then((result) => {
              if (activeRef.current) setEmail(result.ok ? "sent" : "failed");
            })
            .catch(() => {
              if (activeRef.current) setEmail("failed");
            });
        }}
      >
        {email === "sending" ? t("sheetSending") : sent ? t("sheetRefresh") : t("sheetVerify")}
      </button>,
      <span key="favourite" className={styles.sheetSlot}>
        {favourite}
      </span>,
      <span key="cancel" className={styles.sheetSlot}>
        {cancel}
      </span>,
    );
  } else if (mode === "paused" || mode === "not-available") {
    const paused = mode === "paused";
    title = t(paused ? "sheetTitlePaused" : "sheetTitleUnavailable");
    eyebrow = t(paused ? "sheetEyebrowPaused" : "sheetEyebrowUnavailable");
    body = t(paused ? "sheetBodyPaused" : "sheetBodyUnavailable");
    actions.push(
      <button
        key="favourite"
        ref={primaryRef}
        type="button"
        className={styles.sheetPrimary}
        onClick={() => onDecide("favoriteOnly")}
      >
        {t("sheetJustFavourite")}
      </button>,
      <span key="cancel" className={styles.sheetSlot}>
        {cancel}
      </span>,
    );
  } else if (mode === "too-big") {
    title = t("sheetTitleTooBig");
    eyebrow = t("sheetEyebrowTooBig");
    const limit = kind === "screenshot" ? CLOUD_MAX_SCREENSHOT_BYTES : CLOUD_MAX_VIDEO_BYTES;
    body = t("sheetBodyTooBig", {
      limit: formatSize(limit),
      kind: kind === "screenshot" ? t("kindScreenshotPlural") : t("kindRecordingPlural"),
    });
    actions.push(
      <button
        key="favourite"
        ref={primaryRef}
        type="button"
        className={styles.sheetPrimary}
        onClick={() => onDecide("favoriteOnly")}
      >
        {t("sheetJustFavourite")}
      </button>,
      <span key="cancel" className={styles.sheetSlot}>
        {cancel}
      </span>,
    );
  } else {
    title = t("sheetTitleOverQuota");
    eyebrow = t("sheetEyebrowOverQuota");
    body = t("sheetBodyOverQuota", {
      missing: formatSize(missingBytes ?? 0),
    });
    actions.push(
      <button
        key="favourite"
        ref={primaryRef}
        type="button"
        className={styles.sheetPrimary}
        onClick={() => onDecide("favoriteOnly")}
      >
        {t("sheetJustFavourite")}
      </button>,
      <span key="cancel" className={styles.sheetSlot}>
        {cancel}
      </span>,
    );
  }

  return (
    <>
      <div className={styles.sheetScrim} onClick={closeSheet} role="presentation" aria-hidden />
      <div
        {...uiArea("library.sweepCloudSheet")}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-sweep-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        <span className={styles.sheetHandle} aria-hidden />
        <div className={styles.sheetHeader}>
          <div>
            <h2 id={titleId} className={styles.sheetTitle}>
              {title}
            </h2>
            <div className={styles.sheetEyebrow}>{eyebrow}</div>
          </div>
          <button
            type="button"
            className={styles.sheetClose}
            aria-label={t("sheetCancel")}
            title={t("sheetCancel")}
            onClick={closeSheet}
          >
            ×
          </button>
        </div>
        <p className={styles.sheetBody}>{body}</p>
        {mode === "email-unverified" && email === "sent" && (
          <p className={styles.sheetStatus} role="status">
            {t("sheetSent")}
          </p>
        )}
        {mode === "email-unverified" && email === "failed" && (
          <p className={styles.sheetStatus} role="alert">
            {t("sheetSentFailed")}
          </p>
        )}
        {(mode === "signed-out" || mode === "email-unverified") && auth.error && (
          <p className={styles.sheetStatus} role="alert">
            {t("sheetSignInFailed")}
          </p>
        )}
        <div className={styles.sheetActions}>{actions}</div>
      </div>
    </>
  );
}
