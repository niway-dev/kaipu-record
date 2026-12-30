import { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@kaipu/i18n";

import { kl } from "../auth/auth.stylex";
import { signAsset } from "@/hooks/use-videos";
import { statusOf } from "@/lib/api-error";

import { LoadErrorNotice } from "./load-error-notice";

/** A failure this soon after a new address is not an expiry: the file itself does not play. */
export const RENEW_COOLDOWN_MS = 60_000;

/**
 * The video or screenshot behind a signed address. The address expires, so a failure asks for a
 * new one and carries on from the same second; a second failure right after says so. The address
 * stays in this component: never in the page's address, storage or a log.
 */
export function MediaPlayer({
  assetId,
  kind,
  title,
  initialUrl,
  onSessionExpired,
}: {
  assetId: string;
  kind: "recording" | "screenshot";
  title: string;
  initialUrl: string;
  /** The server no longer knows the session, so no new address can be had. */
  onSessionExpired: () => void;
}) {
  const t = useTranslations("videos");
  const [source, setSource] = useState({ url: initialUrl, generation: 0 });
  const [failed, setFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const position = useRef({ time: 0, playing: false });
  const renewing = useRef(false);
  const renewedAt = useRef<number | null>(null);

  // Assigning `src` already reloads, except when the new address equals the old one.
  useEffect(() => {
    if (source.generation > 0) videoRef.current?.load();
  }, [source.generation]);

  async function renew() {
    renewing.current = true;
    renewedAt.current = Date.now();
    try {
      const fresh = await signAsset(assetId);
      setFailed(false);
      setSource((current) => ({ url: fresh.downloadUrl, generation: current.generation + 1 }));
    } catch (error) {
      renewing.current = false;
      if (statusOf(error) === 401) onSessionExpired();
      else setFailed(true);
    }
  }

  function onError() {
    const video = videoRef.current;
    if (video && !renewing.current) {
      position.current = {
        time: video.currentTime || position.current.time,
        playing: !video.paused,
      };
    }
    const last = renewedAt.current;
    if (last !== null && Date.now() - last < RENEW_COOLDOWN_MS) {
      renewing.current = false;
      setFailed(true);
      return;
    }
    void renew();
  }

  function onLoadedMetadata() {
    const video = videoRef.current;
    if (!video || !renewing.current) return;
    renewing.current = false;
    video.currentTime = position.current.time;
    if (position.current.playing) {
      // A browser may refuse to start on its own; the controls are still there.
      void video.play()?.catch(() => {});
    }
  }

  if (failed) {
    return (
      <LoadErrorNotice
        title={kind === "recording" ? t("videoFailed") : t("imageFailed")}
        onRetry={() => void renew()}
      />
    );
  }

  return (
    <div {...stylex.props(s.frame)}>
      {kind === "recording" ? (
        // No captions: these are the person's own screen recordings. No `crossorigin` either,
        // which would need the bucket to allow this origin.
        <video
          ref={videoRef}
          src={source.url}
          aria-label={title}
          controls
          playsInline
          preload="metadata"
          onError={onError}
          onLoadedMetadata={onLoadedMetadata}
          onTimeUpdate={(event) => {
            // A reload rewinds to 0; that is not where the person was.
            if (!renewing.current) position.current.time = event.currentTarget.currentTime;
          }}
          {...stylex.props(s.media)}
        />
      ) : (
        <img
          key={source.generation}
          src={source.url}
          alt={title}
          onError={onError}
          onLoad={() => {
            renewing.current = false;
          }}
          {...stylex.props(s.media)}
        />
      )}
    </div>
  );
}

const s = stylex.create({
  frame: {
    display: "flex",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: kl.bd,
    borderRadius: "16px",
    backgroundColor: "#000000",
  },
  media: { display: "block", width: "100%", maxHeight: "70svh", objectFit: "contain" },
});
