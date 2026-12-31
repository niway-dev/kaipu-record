import { useEffect, useState } from "react";
import { Film, Image as ImageIcon } from "lucide-react";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { SweepItem } from "@shared/sweep-session";
import { mediaUrl } from "@renderer/lib/media-url";
import styles from "./sweep-overlay.module.css";

export interface SweepMediaProps {
  item: SweepItem;
  video?: LibraryVideo;
  live?: boolean;
  variant?: "card" | "inspect";
  onDimensions?(width: number, height: number): void;
}

export function SweepMedia({
  item,
  video,
  live = false,
  variant = "card",
  onDimensions,
}: SweepMediaProps): React.JSX.Element {
  const [failed, setFailed] = useState(false);
  const id = video?.id ?? null;
  const thumbnail = video?.thumbnailUrl ?? null;
  const kind = item.kind;
  const evicted = item.evicted || Boolean(video?.evicted);
  const src =
    id === null || failed || evicted
      ? null
      : kind === "recording"
        ? live
          ? mediaUrl("recording", id)
          : thumbnail
        : kind === "gif"
          ? mediaUrl("recording", id)
          : mediaUrl("screenshot", id);

  useEffect(() => {
    setFailed(false);
  }, [item.assetId, variant, live]);

  const fallback = (
    <div className={styles.mediaFallback} aria-hidden>
      {kind === "screenshot" ? (
        <ImageIcon size={variant === "inspect" ? 40 : 26} strokeWidth={1.5} />
      ) : (
        <Film size={variant === "inspect" ? 40 : 26} strokeWidth={1.5} />
      )}
    </div>
  );

  if (src === null) return fallback;

  if (kind === "recording" && live) {
    return (
      <video
        key={`${item.assetId}-video`}
        className={styles.mediaImage}
        src={src}
        poster={thumbnail ?? undefined}
        autoPlay
        muted
        loop
        playsInline
        preload="metadata"
        onLoadedMetadata={(event) => {
          const { videoWidth, videoHeight } = event.currentTarget;
          if (videoWidth > 0 && videoHeight > 0) onDimensions?.(videoWidth, videoHeight);
        }}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <img
      key={`${item.assetId}-image-${variant}`}
      className={styles.mediaImage}
      src={src}
      alt=""
      draggable={false}
      onLoad={(event) => {
        if (kind === "screenshot") {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          if (naturalWidth > 0 && naturalHeight > 0) onDimensions?.(naturalWidth, naturalHeight);
        }
      }}
      onError={() => setFailed(true)}
    />
  );
}
