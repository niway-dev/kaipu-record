import { useState } from "react";
import { Film, Image as ImageIcon } from "lucide-react";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { SweepItem } from "@shared/sweep-session";
import { mediaUrl } from "@renderer/lib/media-url";
import styles from "./sweep-overlay.module.css";

export interface SweepMediaProps {
  item: SweepItem;
  video?: LibraryVideo;
  /** Only the top card and the inspect preview play a recording. */
  live?: boolean;
  variant?: "card" | "inspect";
  onDimensions?(width: number, height: number): void;
}

/**
 * The capture's picture on a Sweep card or in Inspect. Videos play muted on the top card only;
 * a screenshot shows its stored full image in Inspect and its poster on a card. Nothing loads
 * for an evicted or missing local file.
 */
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
  const src =
    id === null || failed
      ? null
      : kind === "screenshot"
        ? mediaUrl("screenshot", id)
        : mediaUrl("recording", id);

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
