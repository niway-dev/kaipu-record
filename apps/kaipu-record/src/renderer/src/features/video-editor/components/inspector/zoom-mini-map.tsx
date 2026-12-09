import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import { clampAnchor } from "../../zoom/camera-path";
import { useLatest } from "../../use-latest";
import styles from "./inspector.module.css";

type Point = { x: number; y: number };

export function ZoomMiniMap({
  scale,
  center,
  onBegin,
  onMove,
  onEnd,
}: {
  scale: number;
  /** Where the zoom window sits, normalized and already clamped into the frame. */
  center: Point;
  onBegin(): void;
  onMove(center: Point): void;
  onEnd(): void;
}): React.JSX.Element {
  const t = useTranslations("videoEditor");
  const mapRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const [live, setLive] = useState<Point | null>(null);
  const onEndRef = useLatest(onEnd);

  useEffect(
    () => () => {
      if (!dragging.current) return;
      dragging.current = false;
      onEndRef.current();
    },
    [onEndRef],
  );

  const pointAt = (event: React.PointerEvent): Point | null => {
    const rect = mapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return clampAnchor(
      { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height },
      scale,
    );
  };
  const moveTo = (point: Point): void => {
    setLive(point);
    onMove(point);
  };
  const finish = (): void => {
    if (!dragging.current) return;
    dragging.current = false;
    setLive(null);
    onEnd();
  };

  const shown = live ?? center;
  const size = 1 / scale;
  return (
    <div
      ref={mapRef}
      className={styles.miniMap}
      role="group"
      aria-label={t("zoomMiniMap")}
      data-testid="zoom-minimap"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const point = pointAt(event);
        if (!point) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        dragging.current = true;
        onBegin();
        moveTo(point);
      }}
      onPointerMove={(event) => {
        if (!dragging.current) return;
        const point = pointAt(event);
        if (point) moveTo(point);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
    >
      <div
        className={styles.miniMapWindow}
        data-testid="zoom-minimap-window"
        style={{
          left: `${(shown.x - size / 2) * 100}%`,
          top: `${(shown.y - size / 2) * 100}%`,
          width: `${size * 100}%`,
          height: `${size * 100}%`,
        }}
      />
    </div>
  );
}
