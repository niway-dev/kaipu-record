import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@kaipu/i18n";
import {
  clampFrameToDisplay,
  displayRectToWindowLocal,
  windowPointToDisplay,
  ZERO_WINDOW_OFFSET,
  type WindowOriginOffset,
} from "@shared/capture-geometry";
import type {
  CaptureAction,
  CaptureRect,
  RecordingRatio,
  RememberedArea,
} from "@shared/types/screenshot-capture";
import { cropHandles, hitCropHandle, moveCrop, resizeCrop } from "../annotations/crop";
import { handleCursor, type HandleId, type Pt, type Size } from "../annotations/handles";
import type { CropRect } from "../annotations/scene";
import { MIN_AREA_SIZE } from "@shared/capture-geometry";
import { isRecordAction } from "@shared/types/screenshot-capture";
import { actionForKey } from "./overlay-keys";
import {
  devicePixelSize,
  fitRatio,
  ratioValue,
  resizeWithRatio,
  spanWithRatio,
} from "./ratio-geometry";
import { CameraPreview, cameraPreviewPlacement } from "./camera-preview";
import { CaptureWidget } from "./capture-widget";
import type { OverlayChrome } from "./overlay-chrome";
import { workAreaInDisplay, type OverlayQuery } from "./overlay-query";
import styles from "./capture-overlay.module.css";
import { uiArea } from "@renderer/lib/ui-area";

/** How close (DIP) the pointer must be to a handle to grab it. */
const HANDLE_HIT_DIP = 8;

/** A press that moves less than this (DIP) on both axes is a click, not a drag. */
export const MIN_DRAG_DIP = 4;
/** The share of the work area the first box covers when nothing is remembered. */
const DEFAULT_BOX_SHARE = 0.6;

/**
 * The frame this overlay opens with: the remembered one for this display, else a
 * centered box of 60 % of the work area, either way clamped to the work area
 * (Failure 8: a frame remembered before a resolution change is moved, not dropped).
 */
export function initialFrame(
  query: Pick<OverlayQuery, "displayId" | "bounds" | "work">,
  remembered: CaptureRect | null,
): CaptureRect {
  const area = workAreaInDisplay(query);
  const margin = (1 - DEFAULT_BOX_SHARE) / 2;
  const fallback = {
    x: area.x + area.width * margin,
    y: area.y + area.height * margin,
    width: area.width * DEFAULT_BOX_SHARE,
    height: area.height * DEFAULT_BOX_SHARE,
  };
  return clampFrameToDisplay(remembered ?? fallback, {
    id: query.displayId,
    bounds: query.bounds,
    workArea: query.work,
    scaleFactor: 1,
  });
}

// The crop helpers work in 0–1 units of a canvas. Here the canvas is the work area, so
// "clamped to the canvas" means "clamped to the work area" with no extra code.
function toCrop(rect: CaptureRect, area: CaptureRect): CropRect {
  return {
    x: (rect.x - area.x) / area.width,
    y: (rect.y - area.y) / area.height,
    w: rect.width / area.width,
    h: rect.height / area.height,
  };
}

function toPoint(clientX: number, clientY: number, area: CaptureRect): Pt {
  return { x: (clientX - area.x) / area.width, y: (clientY - area.y) / area.height };
}

/** The rectangle spanned by two window points, kept inside the work area, at least 1x1 DIP. */
export function drawnRect(from: Pt, to: Pt, area: CaptureRect): CaptureRect {
  const clampX = (value: number): number =>
    Math.min(Math.max(Math.round(value), area.x), area.x + area.width);
  const clampY = (value: number): number =>
    Math.min(Math.max(Math.round(value), area.y), area.y + area.height);
  const x1 = clampX(from.x);
  const y1 = clampY(from.y);
  const x2 = clampX(to.x);
  const y2 = clampY(to.y);
  const x = Math.min(Math.min(x1, x2), area.x + area.width - 1);
  const y = Math.min(Math.min(y1, y2), area.y + area.height - 1);
  return {
    x,
    y,
    width: Math.max(1, Math.abs(x2 - x1)),
    height: Math.max(1, Math.abs(y2 - y1)),
  };
}

/**
 * `origin` is the box as it was when the drag began: a key press mid-drag restores it, so
 * no half-drawn or half-moved box outlives the drag.
 */
type Drag = { origin: CaptureRect } & (
  | { kind: "move"; from: Pt; start: CropRect }
  | { kind: "resize"; handle: HandleId; start: CropRect }
  | { kind: "draw"; from: Pt; moved: boolean }
);

/** Keys that only change what the next key means; they must not cancel a drag. */
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

interface FrameBoxProps {
  query: OverlayQuery;
  /** The remembered rectangle; a recording area also carries the ratio it was drawn with. */
  remembered: RememberedArea | null;
  chrome: OverlayChrome;
  /**
   * Where the OS put this window relative to its display. The frame stays display-relative
   * DIP; pointer input and painted CSS are translated at the DOM boundary.
   */
  offset?: WindowOriginOffset;
  /**
   * The confirmed frame, display-relative DIP, with the action bar's choice and, when the
   * overlay opened to record, the ratio the box was locked to.
   */
  onConfirm(rect: CaptureRect, action: CaptureAction, ratio?: RecordingRatio): void;
  /**
   * The box settled: a drag ended with a different rectangle, or a ratio chip was chosen. Never
   * called while a drag is in progress, so a listener can treat each call as one final value
   * (NIW2-878: main keeps the latest and saves it once if the pick closes).
   */
  onSettled?(rect: CaptureRect, ratio?: RecordingRatio): void;
}

/**
 * Frame mode: a resizable rectangle with eight handles and a draggable body, redrawn from
 * scratch by dragging on the dim sheet outside it, with the capture widget docked to the work
 * area (ADR 0056). Enter or Capture confirms it, ⌘C / Ctrl+C or Copy confirms it as a copy;
 * Esc (handled by the overlay) cancels. A key press during a drag ends the drag first, and the
 * box is frozen while the countdown runs. Geometry is display-relative DIP; `offset` is how
 * far the OS moved the window from its display's origin, applied only to pointer input and CSS.
 */
export function FrameBox({
  query,
  remembered,
  chrome,
  offset = ZERO_WINDOW_OFFSET,
  onConfirm,
  onSettled,
}: FrameBoxProps): React.JSX.Element {
  const t = useTranslations("screenshots");
  const area = useMemo(() => workAreaInDisplay(query), [query]);
  const size: Size = useMemo(() => ({ w: area.width, h: area.height }), [area]);
  const display = useMemo(
    () => ({ id: query.displayId, bounds: query.bounds, workArea: query.work, scaleFactor: 1 }),
    [query],
  );
  // The ratio chips work in both intents (ADR 0056). A recording area remembers its ratio;
  // a screenshot frame starts free.
  const recording = chrome.intent === "record";
  const [ratio, setRatio] = useState<RecordingRatio>(() =>
    recording ? (remembered?.ratio ?? "free") : "free",
  );
  const [frame, setFrame] = useState<CaptureRect>(() => {
    const start = initialFrame(query, remembered);
    return recording ? fitRatio(start, remembered?.ratio ?? "free", area) : start;
  });
  const locked = ratioValue(ratio);
  const drag = useRef<Drag | null>(null);

  // Latest frame for the window-level Enter listener without re-subscribing per move.
  const latest = useRef(frame);
  latest.current = frame;
  const latestRatio = useRef(ratio);
  latestRatio.current = ratio;
  const confirm = useRef(onConfirm);
  confirm.current = onConfirm;
  const platform = chrome.platform;
  const intent = chrome.intent;

  // Reported once per settle, from an effect so it sees the render that holds the final box.
  // The tick moves only when a drag really ended or a ratio was chosen: a drag cut short by a
  // key (restored to its origin) and a click that did not move the box report nothing.
  const [settleTick, setSettleTick] = useState(0);
  const settled = useRef(onSettled);
  settled.current = onSettled;
  // `recording` is read through a ref, not listed in the deps: a P / V switch after a settle
  // must not re-run the effect, or main (which attributes a report to the intent it holds when
  // it arrives) would save the unchanged box under the new intent.
  const recordingNow = useRef(recording);
  recordingNow.current = recording;
  const reported = useRef<{ rect: CaptureRect; ratio?: RecordingRatio }>({
    rect: frame,
    ratio: recording ? ratio : undefined,
  });
  useEffect(() => {
    if (settleTick === 0) return;
    const rect = latest.current;
    const nextRatio = recordingNow.current ? latestRatio.current : undefined;
    const before = reported.current;
    if (sameRect(before.rect, rect) && before.ratio === nextRatio) return;
    reported.current = { rect, ratio: nextRatio };
    settled.current?.(rect, nextRatio);
  }, [settleTick]);

  // A layout effect, not a passive one: the listener is attached in the commit that paints
  // the box, so a box that says "Enter to capture" always hears Enter. A passive effect
  // runs a task later, and a key that lands in that gap is dropped — the desktop-v0.15.0
  // release verify failed exactly there (a test pressed Enter the moment the box appeared).
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (MODIFIER_KEYS.has(event.key)) return;
      // Whatever the key does next (confirm, switch mode, cancel), the drag ends first.
      const dragging = drag.current;
      drag.current = null;
      const action = actionForKey(event, platform, intent);
      if (action) {
        event.preventDefault();
        // A box under the recording minimum can be shot, never recorded.
        if (isRecordAction(action) && !recordable(latest.current)) return;
        confirm.current(latest.current, action, recording ? latestRatio.current : undefined);
        return;
      }
      if (dragging) setFrame(dragging.origin);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [platform, intent, recording]);

  const fromCrop = (crop: CropRect): CaptureRect =>
    clampFrameToDisplay(
      {
        x: area.x + crop.x * area.width,
        y: area.y + crop.y * area.height,
        width: crop.w * area.width,
        height: crop.h * area.height,
      },
      display,
    );

  const pointerOf = (event: React.PointerEvent<HTMLDivElement>): Pt =>
    windowPointToDisplay({ x: event.clientX, y: event.clientY }, offset);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    // The countdown records the box it started with: a drag now would show one area and
    // record another.
    if (chrome.countdown !== null) return;
    const pointer = pointerOf(event);
    const crop = toCrop(frame, area);
    const point = toPoint(pointer.x, pointer.y, area);
    const tol = { x: HANDLE_HIT_DIP / area.width, y: HANDLE_HIT_DIP / area.height };
    const handle = hitCropHandle(crop, point, tol, size);
    const inside =
      pointer.x >= frame.x &&
      pointer.x <= frame.x + frame.width &&
      pointer.y >= frame.y &&
      pointer.y <= frame.y + frame.height;
    const origin = frame;
    if (handle) drag.current = { origin, kind: "resize", handle, start: crop };
    else if (inside) drag.current = { origin, kind: "move", from: point, start: crop };
    else {
      // The dim sheet: press, drag and release defines a new box.
      drag.current = {
        origin,
        kind: "draw",
        from: pointer,
        moved: false,
      };
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    if (!current) return;
    const pointer = pointerOf(event);
    if (current.kind === "draw") {
      const { from } = current;
      // A click that barely moves keeps the box it found; only a real drag replaces it.
      if (!current.moved) {
        const travelled = Math.max(Math.abs(pointer.x - from.x), Math.abs(pointer.y - from.y));
        if (travelled < MIN_DRAG_DIP) return;
        current.moved = true;
      }
      setFrame(
        locked === null
          ? drawnRect(from, pointer, area)
          : spanWithRatio(from, pointer, locked, area),
      );
      return;
    }
    if (current.kind === "resize" && locked !== null) {
      // The box as it was when the drag began, resized with the ratio locked.
      setFrame(resizeWithRatio(current.origin, current.handle, pointer, locked, area));
      return;
    }
    const point = toPoint(pointer.x, pointer.y, area);
    const next =
      current.kind === "resize"
        ? resizeCrop(current.start, current.handle, point, size)
        : moveCrop(current.start, point.x - current.from.x, point.y - current.from.y);
    setFrame(fromCrop(next));
  };

  const endDrag = (): void => {
    if (drag.current) setSettleTick((tick) => tick + 1);
    drag.current = null;
  };

  const handles = cropHandles(toCrop(frame, area), size);
  const localFrame = displayRectToWindowLocal(frame, offset);
  const localArea = displayRectToWindowLocal(area, offset);
  const placed =
    recording && chrome.toggles?.camera
      ? cameraPreviewPlacement(
          frame,
          chrome.toggles.cameraBubble.size,
          chrome.toggles.cameraBubble.shape,
        )
      : null;
  const preview = placed ? displayRectToWindowLocal(placed, offset) : null;
  const chooseRatio = (next: RecordingRatio): void => {
    setRatio(next);
    setFrame((current) => fitRatio(current, next, area));
    setSettleTick((tick) => tick + 1);
  };

  return (
    <div
      className={`${styles.sheet} ${styles.clear} ${styles.drawable}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div
        role="group"
        aria-label={t("overlay.frame")}
        {...uiArea("captureOverlay.frameBox")}
        data-testid="capture-frame"
        className={recording ? `${styles.frameBox} ${styles.frameBoxRecord}` : styles.frameBox}
        style={{
          left: localFrame.x,
          top: localFrame.y,
          width: localFrame.width,
          height: localFrame.height,
        }}
      />
      {/* Marching ants over the pink border; drawn in window pixels so the dashes keep
          their length whatever the frame's size. */}
      <svg
        className={styles.ants}
        aria-hidden
        style={{
          left: localFrame.x,
          top: localFrame.y,
          width: localFrame.width,
          height: localFrame.height,
        }}
      >
        <rect
          x={0.5}
          y={0.5}
          width={Math.max(0, frame.width - 1)}
          height={Math.max(0, frame.height - 1)}
        />
      </svg>
      {handles.map((handle) => (
        <div
          key={handle.id}
          className={styles.handle}
          style={{
            left: localArea.x + handle.x * area.width,
            top: localArea.y + handle.y * area.height,
            cursor: handleCursor(handle.id),
          }}
        />
      ))}
      {preview && (
        <CameraPreview
          rect={preview}
          shape={chrome.toggles?.cameraBubble.shape}
          cornerRadius={chrome.toggles?.cameraBubble.cornerRadius}
        />
      )}
      <CaptureWidget
        chrome={chrome}
        selection={localFrame}
        area={localArea}
        ratio={ratio}
        onRatio={chooseRatio}
        size={devicePixelSize(frame, query.scaleFactor ?? 1)}
        canRecord={recordable(frame)}
        onAction={(action) => onConfirm(frame, action, recording ? ratio : undefined)}
        devices={chrome.devices}
      />
    </div>
  );
}

function sameRect(a: CaptureRect, b: CaptureRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Big enough to record (ADR 0030): at least `MIN_AREA_SIZE` DIP on each side. */
function recordable(frame: CaptureRect): boolean {
  return frame.width >= MIN_AREA_SIZE && frame.height >= MIN_AREA_SIZE;
}
