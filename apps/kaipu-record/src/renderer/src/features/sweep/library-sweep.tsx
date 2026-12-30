import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Check,
  ChevronDown,
  Clock,
  CloudUpload,
  Sparkles,
  Trash2,
  Undo2,
  X,
  Zap,
} from "lucide-react";
import { KaipuLogo } from "@kaipu/brand";
import { useLocale, useTranslations } from "@kaipu/i18n";
import type { CloudTransfersState } from "@renderer/features/transfers/use-cloud-transfers";
import { useTransferCommands } from "@renderer/features/transfers/use-transfer-commands";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import { useSyncedLibrary } from "@renderer/features/workspaces/synced-library";
import { useReducedMotion } from "@renderer/features/onboarding/demos/use-reduced-motion";
import { TRASH_SKIP_KEY } from "@renderer/features/library/use-trash-actions";
import { calendarDate, formatDuration, formatSize } from "@renderer/features/library/format";
import type { LibraryVideo } from "@renderer/features/library/types";
import { captureEvent } from "@renderer/features/analytics";
import { dismissToast, showToast } from "@renderer/ui/toast-store";
import { uiArea } from "@renderer/lib/ui-area";
import {
  buildSweepQueue,
  duplicateCandidates,
  sweepBytesFreedNow,
  sweepBytesIn30Days,
  sweepBytesToUpload,
  sweepCounts,
  sweepDecisions,
  sweepHints,
  sweepProgress,
  sweepSummary,
  type SweepAction,
  type SweepAgeFilter,
  type SweepHint,
  type SweepItem,
} from "@shared/sweep-session";
import type { SweepApplyResult, SweepUndoFailure } from "@shared/types/library-sweep";
import type { TrashSkipReason } from "@shared/types/library-trash";
import { sweepItemFromVideo } from "./sweep-candidate";
import { SweepCloudSheet, type SweepSheetMode } from "./sweep-cloud-sheet";
import { SweepMedia } from "./sweep-media";
import { useSweepSession, type SweepApplyCause } from "./use-sweep-session";
import {
  isFavouriteOnlyStamp,
  isSweepNudgeDue,
  readSweepNudgeShownAt,
  sweepAgeDays,
  sweepCloudOffer,
  sweepCloudRemainingBytes,
  sweepCloudUsedBytes,
  sweepDragDirection,
  sweepToastCounts,
  writeSweepNudgeShownAt,
  type SweepCloudOffer,
} from "./sweep-logic";
import styles from "./sweep-overlay.module.css";

const FLY_OUT_MS = 340;
const BURST_MS = 800;
const UNDO_ANIM_MS = 520;
const SWEEP_TOAST_MS = 12_000;
const UNDO_FAILED_TOAST_MS = 9000;
const RETRYABLE_UNDO_REASONS = new Set([
  "upload-cancel-failed",
  "cloud-delete-failed",
  "evicted",
  "failed",
]);
const sweepToastIds = new Set<string>();
const suppressFinalizeToastIds = new Set<string>();

const dismissPreviousSweepToasts = (): void => {
  for (const id of sweepToastIds) {
    suppressFinalizeToastIds.add(id);
    dismissToast(id);
    suppressFinalizeToastIds.delete(id);
    sweepToastIds.delete(id);
  }
};

type SheetState =
  | { mode: "local-only" | "signed-out" | "email-unverified"; item: SweepItem }
  | { mode: "too-big"; item: SweepItem }
  | { mode: "over-quota"; item: SweepItem; missingBytes: number };

interface PointerStart {
  x: number;
  y: number;
  item: SweepItem;
}

interface ActionsRef {
  decide(action: SweepAction, item: SweepItem): void;
  triggerCloud(item: SweepItem): void;
  inspect(): void;
}

export interface LibrarySweepProps {
  videos: readonly LibraryVideo[];
  cloud: CloudTransfersState;
  refresh(): Promise<void>;
}

export function LibrarySweep({ videos, cloud, refresh }: LibrarySweepProps): React.JSX.Element {
  const t = useTranslations("sweep");
  const tTrash = useTranslations("trash");
  const locale = useLocale();
  const navigate = useNavigate();
  const synced = useSyncedLibrary();
  const workspaces = useOptionalWorkspaces();
  const workspaceId = workspaces?.active?.id ?? null;
  const workspaceName = workspaces?.active?.name ?? null;
  const autoAppliedRef = useRef<(result: SweepApplyResult, cause: SweepApplyCause) => void>(
    () => {},
  );
  const session = useSweepSession({
    onApplied: (result, cause) => autoAppliedRef.current(result, cause),
  });
  const commands = useTransferCommands();
  const reducedMotion = useReducedMotion();

  const [view, setView] = useState<"closed" | "intro" | "deck">("closed");
  const [age, setAge] = useState<SweepAgeFilter>(30);
  const [openedAge, setOpenedAge] = useState<SweepAgeFilter>(30);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [inspect, setInspect] = useState(false);
  const [freeNowConfirm, setFreeNowConfirm] = useState(false);
  const [confirmRestart, setConfirmRestart] = useState<SweepAgeFilter | null>(null);
  const [drag, setDrag] = useState({ dx: 0, dy: 0 });
  const [dragging, setDragging] = useState(false);
  const [leaving, setLeaving] = useState<{ item: SweepItem; action: SweepAction } | null>(null);
  const [undoAnim, setUndoAnim] = useState<{ action: SweepAction; nonce: number } | null>(null);
  const [burst, setBurst] = useState<{ action: SweepAction; nonce: number } | null>(null);
  const [cloudNotice, setCloudNotice] = useState<{ kind: "trash" | "deleteNow" } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [hashes, setHashes] = useState<Map<string, string>>(new Map());
  const [dims, setDims] = useState<Record<string, { width: number; height: number }>>({});
  const [applying, setApplying] = useState(false);
  const [starting, setStarting] = useState(false);
  const [nudge, setNudge] = useState<"pending" | "visible" | "hidden">("pending");

  const rootRef = useRef<HTMLDivElement>(null);
  const sweepButtonRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const pointerStartRef = useRef<PointerStart | null>(null);
  const dragOffsetRef = useRef({ dx: 0, dy: 0 });
  const leavingTimerRef = useRef<number | null>(null);
  const burstTimerRef = useRef<number | null>(null);
  const undoAnimTimerRef = useRef<number | null>(null);
  const hashRequestedRef = useRef<string | null>(null);
  const cloudNoticeShownRef = useRef(false);
  const finishingRef = useRef(false);
  const startingRef = useRef(false);
  const closedDuringStartRef = useRef(false);
  const unmountedRef = useRef(false);
  const snapshotItemsRef = useRef<SweepItem[]>([]);
  const actionsRef = useRef<ActionsRef>({
    decide: () => {},
    triggerCloud: () => {},
    inspect: () => {},
  });

  const now = Date.now();
  const minuteBucket = Math.floor(now / 60_000);
  const candidates = useMemo(
    () => videos.map(sweepItemFromVideo).filter((item): item is SweepItem => item !== null),
    [videos],
  );
  const queueCounts = useMemo(() => {
    const at = Date.now();
    return {
      30: buildSweepQueue(candidates, { age: 30, now: at }).length,
      90: buildSweepQueue(candidates, { age: 90, now: at }).length,
      all: buildSweepQueue(candidates, { age: "all", now: at }).length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, minuteBucket]);
  const queueCount = queueCounts[30];
  const countFor = (filter: SweepAgeFilter): number =>
    filter === 30 ? queueCounts[30] : filter === 90 ? queueCounts[90] : queueCounts.all;
  const oldBytes = useMemo(
    () =>
      buildSweepQueue(candidates, { age: 30, now: Date.now() }).reduce(
        (sum, item) => sum + item.sizeBytes,
        0,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [candidates, minuteBucket],
  );
  const videoByAsset = useMemo(
    () => new Map(videos.map((video) => [video.assetId, video])),
    [videos],
  );
  const exportedAssetIds = useMemo(
    () =>
      new Set(
        videos
          .map((video) => video.derivedFromAssetId)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    [videos],
  );

  const state = session.state;
  const items = state?.items ?? [];
  const current = items[0] ?? null;
  const history = state?.history ?? [];
  const decisions = state ? sweepDecisions(state) : [];
  const counts = state
    ? sweepCounts(state)
    : { trash: 0, keep: 0, cloud: 0, favoriteOnly: 0, deleteNow: 0 };
  const bytesFreedNow = state ? sweepBytesFreedNow(state) : 0;
  const bytesIn30Days = state ? sweepBytesIn30Days(state) : 0;
  const bytesToUpload = state ? sweepBytesToUpload(state) : 0;
  const progress = state ? sweepProgress(state) : { decided: 0, total: 0, fraction: 0 };

  const allItems = useMemo(() => {
    const seen = new Map<string, SweepItem>();
    for (const item of state?.items ?? []) seen.set(item.assetId, item);
    for (const entry of state?.history ?? []) seen.set(entry.item.assetId, entry.item);
    if (leaving) seen.set(leaving.item.assetId, leaving.item);
    return [...seen.values()];
  }, [state, leaving]);
  const latestStateRef = useRef(state);
  latestStateRef.current = state;
  const titlesRef = useRef<Map<string, string>>(new Map());
  titlesRef.current = new Map(allItems.map((item) => [item.assetId, item.title]));

  const plannedUploads = useMemo(
    () =>
      (state?.history ?? []).flatMap((entry) =>
        entry.action === "cloud" && !entry.item.inCloud && entry.item.kind !== "gif"
          ? [{ kind: entry.item.kind, fileSizeBytes: entry.item.sizeBytes }]
          : [],
      ),
    [state],
  );

  const hintItems = useMemo(
    () =>
      allItems.map((item) => ({
        assetId: item.assetId,
        kind: item.kind,
        sizeBytes: item.sizeBytes,
        editorOpenedAt: item.editorOpenedAt,
        derivedFromAssetId: item.derivedFromAssetId,
        evicted: item.evicted,
      })),
    [allItems],
  );
  const hints = useMemo(
    () => sweepHints(hintItems, { exportedAssetIds, hashes }),
    [hintItems, exportedAssetIds, hashes],
  );

  const currentOffer: SweepCloudOffer | null = current
    ? sweepCloudOffer(current, cloud.readiness, cloud.usage, plannedUploads)
    : null;
  const cloudRemaining = sweepCloudRemainingBytes(cloud.usage, bytesToUpload);
  const cloudUsed = sweepCloudUsedBytes(cloud.usage, bytesToUpload);
  const cloudOn = cloud.readiness === "ready";
  const favouriteStamp = currentOffer !== null && isFavouriteOnlyStamp(currentOffer);
  const isOpen = view !== "closed";
  const busy = leaving !== null || applying || starting;
  const summary = state ? sweepSummary(state) : null;

  const resetSweepUi = (): void => {
    setSheet(null);
    setInspect(false);
    setFreeNowConfirm(false);
    setConfirmRestart(null);
    setLeaving(null);
    setDragging(false);
    setDrag({ dx: 0, dy: 0 });
    dragOffsetRef.current = { dx: 0, dy: 0 };
    pointerStartRef.current = null;
    setUndoAnim(null);
    setBurst(null);
    setCloudNotice(null);
    cloudNoticeShownRef.current = false;
    if (leavingTimerRef.current !== null) {
      clearTimeout(leavingTimerRef.current);
      leavingTimerRef.current = null;
    }
  };

  const resetForNewSession = (): void => {
    resetSweepUi();
    setHashes(new Map());
    hashRequestedRef.current = null;
  };

  const closeOverlay = (): void => {
    setView("closed");
    resetForNewSession();
  };

  useEffect(() => {
    if (view !== "closed" || nudge !== "pending") return;
    if (queueCount <= 0) return;
    const at = Date.now();
    if (isSweepNudgeDue(readSweepNudgeShownAt(), at, queueCount)) {
      writeSweepNudgeShownAt(at);
      setNudge("visible");
    } else {
      setNudge("hidden");
    }
  }, [queueCount, nudge, view]);

  useEffect(() => {
    const sessionId = session.sessionId;
    if (view === "closed" || !sessionId) return;
    if (hashRequestedRef.current === sessionId) return;
    hashRequestedRef.current = sessionId;
    const dup = duplicateCandidates(snapshotItemsRef.current);
    if (dup.length === 0) return;
    let live = true;
    void window.electronAPI
      .hashSweepCandidates({ sessionId, assetIds: dup.map((item) => item.assetId) })
      .then((result) => {
        if (!live || !result.ok) return;
        setHashes(new Map(result.hashes.map((hash) => [hash.assetId, hash.sha256])));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [view, session.sessionId]);

  useEffect(() => {
    if (view === "deck" && session.state) session.reconcile(videos);
  }, [videos, view, session.state, session]);

  useEffect(() => {
    if (view === "deck" && state !== null && state.items.length === 0) {
      setAnnouncement(t("announceSummary", { count: sweepDecisions(state).length }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, state?.items.length]);

  useEffect(() => {
    if (view === "deck" && session.state === null && !applying && leaving === null) {
      setView("closed");
      resetSweepUi();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, session.state, applying, leaving]);

  useEffect(() => {
    if (!isOpen) return;
    const root = rootRef.current;
    const buttonEl = sweepButtonRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = opener;
    root?.focus({ preventScroll: true });
    return () => {
      const target = openerRef.current?.isConnected ? openerRef.current : buttonEl;
      target?.focus({ preventScroll: true });
    };
  }, [isOpen]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (leavingTimerRef.current !== null) clearTimeout(leavingTimerRef.current);
      if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current);
      if (undoAnimTimerRef.current !== null) clearTimeout(undoAnimTimerRef.current);
    };
  }, []);

  const skipReasonText = (reason: TrashSkipReason | "invalid-decision"): string =>
    reason === "invalid-decision"
      ? t("skipInvalidDecision")
      : tTrash(TRASH_SKIP_KEY[reason] as Parameters<typeof tTrash>[0]);

  const undoReasonText = (failure: SweepUndoFailure): string => {
    const key =
      failure.reason === "not-found"
        ? "undoReasonNotFound"
        : failure.reason === "already-live"
          ? "undoReasonAlreadyLive"
          : failure.reason === "evicted"
            ? "undoReasonEvicted"
            : failure.reason === "upload-cancel-failed"
              ? "undoReasonUploadCancelFailed"
              : failure.reason === "cloud-delete-failed"
                ? "undoReasonCloudDeleteFailed"
                : failure.reason === "cloud-origin-unproven"
                  ? "undoReasonCloudOriginUnproven"
                  : "undoReasonFailed";
    return t(key);
  };

  const triggerDecision = (action: SweepAction, item: SweepItem): void => {
    if (leavingTimerRef.current !== null || leaving !== null || applying) return;
    const top = latestStateRef.current?.items[0] ?? null;
    if (!top || top.assetId !== item.assetId) return;
    setSheet(null);
    setInspect(false);
    setConfirmRestart(null);
    setDragging(false);
    setDrag({ dx: 0, dy: 0 });
    dragOffsetRef.current = { dx: 0, dy: 0 };
    pointerStartRef.current = null;
    setLeaving({ item, action });
    const delay = reducedMotion ? 0 : FLY_OUT_MS;
    leavingTimerRef.current = window.setTimeout(() => {
      leavingTimerRef.current = null;
      const moved = session.dispatch(action, item.assetId);
      setLeaving(null);
      if (!moved) {
        if (action === "later" && latestStateRef.current?.items[0]?.assetId === item.assetId) {
          setAnnouncement(t("laterOnce"));
        }
        return;
      }
      if ((action === "trash" || action === "deleteNow") && item.inCloud) {
        if (!cloudNoticeShownRef.current) {
          cloudNoticeShownRef.current = true;
          setCloudNotice({ kind: action === "deleteNow" ? "deleteNow" : "trash" });
        }
      }
      if (!reducedMotion) {
        setBurst({ action, nonce: Date.now() });
        if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current);
        burstTimerRef.current = window.setTimeout(() => setBurst(null), BURST_MS);
      }
      const title = item.title || t("untitled");
      const key =
        action === "trash"
          ? "announceTrash"
          : action === "deleteNow"
            ? "announceDeleteNow"
            : action === "keep"
              ? "announceKeep"
              : action === "cloud"
                ? "announceCloud"
                : action === "favoriteOnly"
                  ? "announceFavourite"
                  : "announceLater";
      setAnnouncement(t(key, { title }));
    }, delay);
  };

  const handleCloudOffer = (item: SweepItem, offer: SweepCloudOffer): void => {
    if (offer.kind === "cloud") {
      triggerDecision("cloud", item);
      return;
    }
    if (offer.kind === "favourite-only") {
      triggerDecision("favoriteOnly", item);
      return;
    }
    const top = latestStateRef.current?.items[0] ?? null;
    if (!top || top.assetId !== item.assetId) return;
    setDragging(false);
    setDrag({ dx: 0, dy: 0 });
    dragOffsetRef.current = { dx: 0, dy: 0 };
    pointerStartRef.current = null;
    setInspect(false);
    if (offer.kind === "sheet") {
      setSheet({ mode: offer.mode, item });
      return;
    }
    if (offer.fit.kind === "over-quota") {
      setSheet({ mode: "over-quota", item, missingBytes: offer.fit.missingBytes });
    } else {
      setSheet({ mode: "too-big", item });
    }
  };

  const triggerCloud = (item: SweepItem): void => {
    if (leavingTimerRef.current !== null || leaving !== null || applying || sheet) return;
    const top = latestStateRef.current?.items[0] ?? null;
    if (!top || top.assetId !== item.assetId) return;
    const offer = sweepCloudOffer(item, cloud.readiness, cloud.usage, plannedUploads);
    handleCloudOffer(item, offer);
  };

  const decideFromSheet = (
    item: SweepItem,
    mode: SweepSheetMode,
    action: "cloud" | "favoriteOnly",
  ): void => {
    const top = latestStateRef.current?.items[0] ?? null;
    if (!top || top.assetId !== item.assetId) {
      setSheet(null);
      return;
    }
    setSheet(null);
    if (action === "favoriteOnly") {
      triggerDecision("favoriteOnly", item);
      return;
    }
    const readiness = mode === "local-only" ? "ready" : cloud.readiness;
    const offer = sweepCloudOffer(item, readiness, cloud.usage, plannedUploads);
    handleCloudOffer(item, offer);
  };

  const triggerUndo = (): void => {
    if (leavingTimerRef.current !== null || leaving !== null || applying) return;
    const stateNow = latestStateRef.current;
    if (!stateNow || stateNow.history.length === 0) return;
    const moved = session.dispatch("undo");
    if (!moved) return;
    setSheet(null);
    setInspect(false);
    setCloudNotice(null);
    setAnnouncement(t("announceUndo"));
    setUndoAnim({ action: moved.action, nonce: Date.now() });
    if (undoAnimTimerRef.current !== null) clearTimeout(undoAnimTimerRef.current);
    undoAnimTimerRef.current = window.setTimeout(() => setUndoAnim(null), UNDO_ANIM_MS);
  };

  actionsRef.current = {
    decide: triggerDecision,
    triggerCloud,
    inspect: () => {
      if (current && leaving === null && !applying && !sheet) setInspect(true);
    },
  };

  const startSweep = async (filter: SweepAgeFilter): Promise<void> => {
    if (startingRef.current) return;
    startingRef.current = true;
    closedDuringStartRef.current = false;
    setStarting(true);
    const openedAt = Date.now();
    const snapshot = buildSweepQueue(candidates, { age: filter, now: openedAt });
    try {
      const result = await session.open(videos, { age: filter, now: openedAt });
      if (closedDuringStartRef.current) {
        if (result.ok) {
          dismissPreviousSweepToasts();
          session.discard();
        }
        return;
      }
      if (!result.ok) {
        showToast({ message: result.reason === "busy" ? t("busy") : t("unavailable") });
        setView("closed");
        return;
      }
      dismissPreviousSweepToasts();
      resetForNewSession();
      snapshotItemsRef.current = snapshot;
      setOpenedAge(filter);
      setAge(filter);
      setView("deck");
      captureEvent("sweep_opened", {
        ageFilter: filter === "all" ? "all" : String(filter),
        queueSize: snapshot.length,
      });
    } finally {
      startingRef.current = false;
      closedDuringStartRef.current = false;
      setStarting(false);
    }
  };

  const openIntro = (): void => {
    setAge(30);
    setView("intro");
    setNudge("hidden");
  };

  const closeOrFinish = (): void => {
    if (view === "intro") {
      if (startingRef.current) closedDuringStartRef.current = true;
      else session.discard();
      closeOverlay();
      return;
    }
    void finishSweep();
  };

  const finalizeBatch = async (batchId: string): Promise<void> => {
    try {
      await session.finalizeBatch(batchId);
    } catch {}
  };

  const showUndoRetryToast = (
    batchId: string,
    restoredCount: number,
    failed: SweepUndoFailure[],
    titles: Map<string, string>,
  ): void => {
    const retryable = failed.some((failure) => RETRYABLE_UNDO_REASONS.has(failure.reason));
    const restored = restoredCount > 0 ? ` · ${t("undoDoneDetail", { count: restoredCount })}` : "";
    const detail =
      `${t("undoFailedDetail", { count: failed.length })}${restored} · ` +
      failed
        .map((failure) =>
          t("undoFailedItem", {
            title: titles.get(failure.assetId) ?? t("untitled"),
            reason: undoReasonText(failure),
          }),
        )
        .join(" · ");
    const toastId = showToast({
      message: t("undoFailed"),
      detail: detail || t("undoFailedDetail", { count: failed.length }),
      durationMs: UNDO_FAILED_TOAST_MS,
      sticky: retryable,
      ...(retryable
        ? {
            action: {
              label: t("undoAll"),
              onClick: () => {
                void runUndoAll(batchId, titles);
              },
            },
          }
        : {}),
    });
    sweepToastIds.add(toastId);
  };

  const showUndoRejectedToast = (batchId: string, titles: Map<string, string>): void => {
    const toastId = showToast({
      message: t("undoRequestFailed"),
      detail: t("undoRequestFailedDetail"),
      sticky: true,
      action: {
        label: t("undoAll"),
        onClick: () => {
          void runUndoAll(batchId, titles);
        },
      },
    });
    sweepToastIds.add(toastId);
  };

  const runUndoAll = async (batchId: string, titles: Map<string, string>): Promise<void> => {
    let result: Awaited<ReturnType<typeof session.undoBatch>>;
    try {
      result = await session.undoBatch(batchId);
    } catch {
      showUndoRejectedToast(batchId, titles);
      return;
    }
    if (result.ok) {
      if (!unmountedRef.current) void refresh();
      captureEvent("sweep_undone", {
        restored: result.restored.length,
        failed: result.failed.length,
      });
      if (result.failed.length === 0) {
        showToast({
          message: t("undoDone"),
          detail: t("undoDoneDetail", { count: result.restored.length }),
          tone: "success",
          durationMs: 8000,
        });
        return;
      }
      showUndoRetryToast(batchId, result.restored.length, result.failed, titles);
      return;
    }
    captureEvent("sweep_undone", { restored: 0, failed: 0, refusal: result.reason });
    const detail =
      result.reason === "not-found"
        ? t("undoRefusedNotFound")
        : result.reason === "foreign-workspace"
          ? t("undoRefusedForeignWorkspace")
          : t("undoRefusedForeignAccount");
    showToast({ message: t("undoRefused"), detail, durationMs: 9000 });
  };

  const showSkippedResult = (result: SweepApplyResult, titles: Map<string, string>): void => {
    if (result.failed.length === 0) return;
    const detail = result.failed
      .map((failure) =>
        t("skippedItem", {
          title: titles.get(failure.assetId) ?? t("untitled"),
          reason: skipReasonText(failure.reason),
        }),
      )
      .join(" · ");
    let skippedId = "";
    skippedId = showToast({
      message: t("skippedToast", { count: result.failed.length }),
      detail,
      durationMs: SWEEP_TOAST_MS,
      onDismiss: () => {
        sweepToastIds.delete(skippedId);
      },
    });
    sweepToastIds.add(skippedId);
  };

  const showSweepResult = (result: SweepApplyResult, titles: Map<string, string>): void => {
    showSkippedResult(result, titles);
    if (result.applied.length > 0) {
      const toastCounts = sweepToastCounts(result.applied);
      const detail = t("finishedDetail", {
        trash: toastCounts.trash,
        deleted: toastCounts.deleted,
        kept: toastCounts.kept,
        uploading: toastCounts.uploading,
      });
      let undoRequested = false;
      let toastId = "";
      toastId = showToast({
        message: t("finished"),
        detail,
        tone: "success",
        durationMs: SWEEP_TOAST_MS,
        ui: uiArea("library.sweepToast"),
        action: {
          label: t("undoAll"),
          onClick: () => {
            undoRequested = true;
            void runUndoAll(result.batchId, titles);
          },
        },
        ...(toastCounts.trash > 0
          ? {
              secondAction: {
                label: t("openTrash"),
                dismiss: false,
                onClick: () => navigate("/trash"),
              },
            }
          : {}),
        onDismiss: () => {
          sweepToastIds.delete(toastId);
          if (!undoRequested && !suppressFinalizeToastIds.has(toastId)) {
            void finalizeBatch(result.batchId);
          }
        },
      });
      sweepToastIds.add(toastId);
    }
  };

  const appliedActionCounts = (
    result: SweepApplyResult,
  ): {
    trash: number;
    keep: number;
    cloud: number;
    favoriteOnly: number;
    deleteNow: number;
  } => {
    const applied = { trash: 0, keep: 0, cloud: 0, favoriteOnly: 0, deleteNow: 0 };
    for (const item of result.applied) applied[item.action] += 1;
    return applied;
  };

  const finishSweep = async (options?: { trashAsDeleteNow?: boolean }): Promise<void> => {
    if (finishingRef.current || leaving !== null) return;
    const stateNow = session.state;
    const decisionsNow = stateNow ? sweepDecisions(stateNow) : [];
    if (!stateNow || decisionsNow.length === 0) {
      session.discard();
      closeOverlay();
      return;
    }
    finishingRef.current = true;
    setApplying(true);
    const titles = new Map(allItems.map((item) => [item.assetId, item.title]));
    try {
      const result = await session.applyAndClose(options);
      if (!result) return;
      closeOverlay();
      void refresh();
      captureEvent("sweep_finished", {
        ...appliedActionCounts(result),
        failed: result.failed.length,
      });
      showSweepResult(result, titles);
    } finally {
      setApplying(false);
      finishingRef.current = false;
    }
  };

  autoAppliedRef.current = (result, cause) => {
    captureEvent("sweep_finished", {
      ...appliedActionCounts(result),
      failed: result.failed.length,
    });
    if (cause === "unmount") {
      showSweepResult(result, titlesRef.current);
      return;
    }
    showSkippedResult(result, titlesRef.current);
  };

  useEffect(() => {
    if (!dragging || !isOpen) return;
    const move = (event: PointerEvent): void => {
      const start = pointerStartRef.current;
      if (!start) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      dragOffsetRef.current = { dx, dy };
      setDrag({ dx, dy });
    };
    const finish = (): void => {
      const start = pointerStartRef.current;
      if (!start) return;
      pointerStartRef.current = null;
      setDragging(false);
      const { dx, dy } = dragOffsetRef.current;
      const far = Math.max(Math.abs(dx), Math.abs(dy));
      if (far < 6) {
        setDrag({ dx: 0, dy: 0 });
        dragOffsetRef.current = { dx: 0, dy: 0 };
        actionsRef.current.inspect();
        return;
      }
      const direction = sweepDragDirection(dx, dy);
      if (direction !== null && far > 110) {
        setDrag({ dx: 0, dy: 0 });
        dragOffsetRef.current = { dx: 0, dy: 0 };
        if (direction === "left") actionsRef.current.decide("trash", start.item);
        else if (direction === "right") actionsRef.current.decide("keep", start.item);
        else if (direction === "up") actionsRef.current.triggerCloud(start.item);
        else actionsRef.current.decide("later", start.item);
        return;
      }
      setDrag({ dx: 0, dy: 0 });
      dragOffsetRef.current = { dx: 0, dy: 0 };
    };
    const cancel = (): void => {
      pointerStartRef.current = null;
      setDragging(false);
      setDrag({ dx: 0, dy: 0 });
      dragOffsetRef.current = { dx: 0, dy: 0 };
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [dragging, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const inField = Boolean(
        target?.closest?.(
          'input, textarea, select, [contenteditable="true"], [contenteditable=""]',
        ),
      );
      if (event.metaKey || event.ctrlKey || event.altKey || inField) return;

      const modalScope =
        freeNowConfirm || confirmRestart !== null
          ? rootRef.current?.querySelector<HTMLElement>('[role="alertdialog"]')
          : sheet
            ? rootRef.current?.querySelector<HTMLElement>('[data-sweep-modal="true"]')
            : null;
      if (modalScope === undefined) return;
      const trapScope: ParentNode = modalScope ?? rootRef.current ?? document;

      if (event.key === "Tab") {
        const focusable = [
          ...trapScope.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        ].filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusable.length === 0) {
          event.preventDefault();
          return;
        }
        const active = document.activeElement as HTMLElement | null;
        const index = active ? focusable.indexOf(active) : -1;
        if (event.shiftKey) {
          if (index <= 0) {
            event.preventDefault();
            focusable[focusable.length - 1]?.focus();
          }
        } else if (index === -1 || index === focusable.length - 1) {
          event.preventDefault();
          focusable[0]?.focus();
        }
        return;
      }

      if (event.repeat) return;

      if (freeNowConfirm || confirmRestart !== null) {
        if (event.key === "Escape") {
          event.preventDefault();
          setFreeNowConfirm(false);
          setConfirmRestart(null);
        }
        return;
      }
      if (sheet) {
        if (event.key === "Escape") {
          event.preventDefault();
          setSheet(null);
          rootRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (busy && !(starting && view === "intro")) return;

      const externalModal = [
        ...document.querySelectorAll<HTMLElement>(
          '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
        ),
      ].some((element) => element !== rootRef.current && !rootRef.current?.contains(element));
      if (externalModal) return;

      const key = event.key;
      if (view === "intro") {
        if (key === "Enter") {
          if (target?.closest?.("button, a") && target !== rootRef.current) return;
          event.preventDefault();
          const selected = countFor(age);
          if (selected > 0) void startSweep(age);
        } else if (key === "Escape") {
          event.preventDefault();
          closeOrFinish();
        }
        return;
      }

      if (!state) return;

      if (inspect) {
        if (key === " " && target?.closest?.("button, a, [role='button']")) return;
        if (key === " " || key === "Escape") {
          event.preventDefault();
          setInspect(false);
          return;
        }
      } else if (key === "Escape") {
        event.preventDefault();
        closeOrFinish();
        return;
      }

      if (!current) {
        if (key === "z" || key === "Z") {
          event.preventDefault();
          triggerUndo();
        }
        return;
      }

      if (key === " " || key === "Spacebar") {
        if (target?.closest?.("button, a, [role='button']")) return;
        event.preventDefault();
        setInspect((open) => !open);
        return;
      }
      if (key === "z" || key === "Z") {
        event.preventDefault();
        triggerUndo();
        return;
      }
      const actionForKey: Record<string, () => void> = {
        ArrowLeft: () => triggerDecision("trash", current),
        ArrowRight: () => triggerDecision("keep", current),
        ArrowUp: () => triggerCloud(current),
        ArrowDown: () => triggerDecision("later", current),
        Backspace: () => triggerDecision("deleteNow", current),
        Delete: () => triggerDecision("deleteNow", current),
      };
      const run = actionForKey[key];
      if (run) {
        if (
          key !== "ArrowLeft" &&
          key !== "ArrowRight" &&
          key !== "ArrowUp" &&
          key !== "ArrowDown"
        ) {
          if (target?.closest?.("button, a")) return;
        }
        event.preventDefault();
        run();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isOpen,
    view,
    sheet,
    inspect,
    freeNowConfirm,
    confirmRestart,
    leaving,
    applying,
    starting,
    state,
    current,
    age,
    reducedMotion,
    cloud.readiness,
    cloud.usage,
    plannedUploads,
  ]);

  const currentVideo = current ? videoByAsset.get(current.assetId) : undefined;
  const currentHints: SweepHint[] = current ? (hints.get(current.assetId) ?? []) : [];
  const dragDirection = sweepDragDirection(drag.dx, drag.dy);
  const dragProgress = Math.min(1, Math.max(Math.abs(drag.dx), Math.abs(drag.dy)) / 110);

  const ageText = (createdAt: number): string => {
    const days = sweepAgeDays(createdAt, now);
    if (days >= 365) return t("ageOverYear");
    if (days < 1) return t("ageToday");
    return t("ageDays", { count: days });
  };
  const kindText = (kind: SweepItem["kind"]): string =>
    kind === "recording"
      ? t("kindRecording")
      : kind === "screenshot"
        ? t("kindScreenshot")
        : t("kindGif");
  const dimensionsOf = (item: SweepItem): string | null => {
    const video = videoByAsset.get(item.assetId);
    const capture = video?.capture;
    if (capture && capture.width > 0 && capture.height > 0) {
      return `${capture.width} × ${capture.height}`;
    }
    if (item.kind === "gif" && video?.gif) return `${video.gif.width} × ${video.gif.height}`;
    const loaded = dims[item.assetId];
    if (loaded) return `${loaded.width} × ${loaded.height}`;
    return null;
  };
  const fromOf = (item: SweepItem): string => {
    const mode = videoByAsset.get(item.assetId)?.capture?.mode;
    if (mode === "screen") return t("fromScreen");
    if (mode === "window") return t("fromWindow");
    if (mode === "area") return t("fromArea");
    if (mode === "import") return t("fromImported");
    return t("fromKaipu");
  };
  const hintText = (hint: SweepHint): string => {
    switch (hint) {
      case "neverOpened":
        return t("hintNeverOpened");
      case "biggestFile":
        return t("hintBiggestFile");
      case "alreadyExported":
        return t("hintAlreadyExported");
      case "possibleDuplicate":
        return t("hintPossibleDuplicate");
    }
  };
  const filterKey = (filter: SweepAgeFilter): "filter30" | "filter90" | "filterAll" =>
    filter === 30 ? "filter30" : filter === 90 ? "filter90" : "filterAll";
  const introFilterKey = (
    filter: SweepAgeFilter,
  ): "introFilter30" | "introFilter90" | "introFilterAll" =>
    filter === 30 ? "introFilter30" : filter === 90 ? "introFilter90" : "introFilterAll";
  const nextFilter = (filter: SweepAgeFilter): SweepAgeFilter =>
    filter === 30 ? 90 : filter === 90 ? "all" : 30;

  const restartWithFilter = (next: SweepAgeFilter): void => {
    setConfirmRestart(null);
    session.discard();
    resetForNewSession();
    setOpenedAge(next);
    setAge(next);
    setView("intro");
    if (countFor(next) === 0) {
      return;
    }
    void startSweep(next);
  };

  const cycleFilter = (): void => {
    if (!state || busy) return;
    const next = nextFilter(openedAge);
    if (decisions.length > 0) {
      setConfirmRestart(next);
      return;
    }
    restartWithFilter(next);
  };

  const decidedHistory = history.filter((entry) => entry.action !== "later");
  const total = state?.total ?? 0;
  const done = progress.decided;
  const counter = Math.min(done + (current ? 1 : 0), total);
  const trashPile = history
    .filter((entry) => entry.action === "trash")
    .slice(-4)
    .map((entry) => entry.item);
  const keepPile = history
    .filter((entry) => entry.action === "keep")
    .slice(-4)
    .map((entry) => entry.item);

  const leavingTransform = (action: SweepAction): React.CSSProperties => {
    switch (action) {
      case "trash":
        return { transform: "translate(-560px, 90px) rotate(-26deg) scale(.5)", opacity: 0.25 };
      case "keep":
        return { transform: "translate(560px, 40px) rotate(22deg) scale(.55)", opacity: 0.25 };
      case "cloud":
      case "favoriteOnly":
        return { transform: "translate(0, -700px) scale(.6)", opacity: 0.25 };
      case "later":
        return { transform: "translateY(46px) scale(.86)", opacity: 0 };
      case "deleteNow":
        return {
          transform: "scale(.15) rotate(14deg)",
          opacity: 0,
          filter: "brightness(2.4) blur(5px)",
        };
    }
  };

  const topCardStyle = (): React.CSSProperties => {
    if (leaving) return leavingTransform(leaving.action);
    if (dragging) {
      return {
        transform: `translate(${drag.dx}px, ${drag.dy}px) rotate(${reducedMotion ? 0 : drag.dx * 0.05}deg)`,
      };
    }
    return {};
  };

  const stampOpacity = (action: SweepAction): number => {
    if (leaving) return leaving.action === action ? 1 : 0;
    if (!dragging || dragDirection === null) return 0;
    if (action === "trash" && dragDirection === "left") return dragProgress;
    if (action === "keep" && dragDirection === "right") return dragProgress;
    if (action === "cloud" && dragDirection === "up") return dragProgress;
    if (action === "later" && dragDirection === "down") return dragProgress;
    return 0;
  };

  const trashZoneActive =
    dragDirection === "left" || leaving?.action === "trash" || leaving?.action === "deleteNow";
  const keepZoneActive = dragDirection === "right" || leaving?.action === "keep";

  const sheetItem = sheet?.item ?? null;
  let sheetMode: SweepSheetMode | null = sheet?.mode ?? null;
  let sheetMissingBytes = sheet?.mode === "over-quota" ? sheet.missingBytes : undefined;
  if (
    sheet &&
    sheetMode !== null &&
    (sheetMode === "signed-out" || sheetMode === "email-unverified")
  ) {
    if (
      cloud.readiness === "local-only" ||
      cloud.readiness === "signed-out" ||
      cloud.readiness === "email-unverified"
    ) {
      sheetMode = cloud.readiness;
    } else if (cloud.readiness === "uploads-paused") {
      sheetMode = "paused";
    } else if (cloud.readiness === "not-available" || cloud.readiness === "flag-off") {
      sheetMode = "not-available";
    } else if (cloud.readiness === "ready") {
      const offer = sweepCloudOffer(sheet.item, "ready", cloud.usage, plannedUploads);
      if (offer.kind === "refused") {
        sheetMode = offer.fit.kind === "too-big" ? "too-big" : "over-quota";
        sheetMissingBytes = offer.fit.kind === "over-quota" ? offer.fit.missingBytes : undefined;
      } else if (offer.kind === "favourite-only") {
        sheetMode = "not-available";
      }
    }
  }

  return (
    <>
      <button
        ref={sweepButtonRef}
        {...uiArea("library.sweepButton")}
        type="button"
        className={styles.sweepButton}
        aria-label={
          queueCount > 0 ? t("sweepButtonCount", { count: queueCount }) : t("sweepButtonZero")
        }
        title={queueCount > 0 ? t("sweepButtonTitle") : t("sweepButtonZero")}
        onClick={openIntro}
      >
        <Sparkles size={15} strokeWidth={1.9} aria-hidden />
        {t("sweepButton")}
        {queueCount > 0 ? (
          <span className={styles.sweepCount} aria-hidden>
            {queueCount}
          </span>
        ) : (
          <span className={styles.sweepCheck} aria-hidden>
            <Check size={13} strokeWidth={2.6} />
          </span>
        )}
      </button>

      {nudge === "visible" && view === "closed" && (
        <div
          {...uiArea("library.sweepNudge")}
          className={styles.nudge}
          role="status"
          data-reduced={reducedMotion}
        >
          <KaipuLogo use="search" size={52} className={styles.nudgeLogo} />
          <div className={styles.nudgeText}>
            <div className={styles.nudgeTitle}>
              {t("nudgeTitle", { count: queueCount, days: 30 })}
            </div>
            <div className={styles.nudgeBody}>{t("nudgeBody", { size: formatSize(oldBytes) })}</div>
          </div>
          <button
            type="button"
            className={styles.nudgeNotNow}
            onClick={() => {
              writeSweepNudgeShownAt(Date.now());
              setNudge("hidden");
            }}
          >
            {t("nudgeNotNow")}
          </button>
          <button type="button" className={styles.nudgeSweep} onClick={openIntro}>
            {t("nudgeSweepThem")}
          </button>
        </div>
      )}

      {isOpen && (
        <div
          ref={rootRef}
          className={styles.overlay}
          data-reduced={reducedMotion}
          role="dialog"
          aria-modal="true"
          aria-label={t("title")}
          tabIndex={-1}
        >
          <div className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
            {announcement}
          </div>

          <div {...uiArea("library.sweepLeft")} className={styles.sideColumn}>
            <div className={styles.strip}>
              <div className={styles.stripLabelRow}>
                <Sparkles size={14} strokeWidth={2} aria-hidden />
                <span className={styles.stripLabel}>{t("freedSoFar")}</span>
                <span className={styles.stripExtra}>
                  {t("counter", { done: done, total: total })}
                </span>
              </div>
              <div className={styles.stripValue}>{formatSize(bytesFreedNow)}</div>
              {bytesIn30Days > 0 && (
                <div className={styles.stripSub}>
                  {t("in30Days", { size: formatSize(bytesIn30Days) })}
                </div>
              )}
            </div>
            <div
              className={`${styles.zone} ${styles.zoneTrash}`}
              data-active={trashZoneActive || undefined}
            >
              <div className={styles.zoneLabelRow}>
                <Trash2 size={15} strokeWidth={2} aria-hidden />
                <span className={styles.zoneLabel}>{t("zoneTrash")}</span>
              </div>
              <div className={styles.zoneCount}>{counts.trash}</div>
              <div className={styles.zoneSub}>
                {t("zoneTrashSub")}
                {counts.deleteNow > 0 && (
                  <>
                    <br />
                    <span className={styles.zoneSubFaint}>
                      {t("zoneTrashDeleted", { count: counts.deleteNow })}
                    </span>
                  </>
                )}
              </div>
              <div className={styles.zonePile}>
                {trashPile.map((item, index, list) => (
                  <MiniCard
                    key={`${item.assetId}-${index}`}
                    video={videoByAsset.get(item.assetId)}
                    index={index}
                    count={list.length}
                  />
                ))}
              </div>
              <div className={styles.zoneArrow}>{t("zoneTrashArrow")}</div>
              {burst &&
                (burst.action === "trash" || burst.action === "deleteNow") &&
                !reducedMotion && <Burst action={burst.action} nonce={burst.nonce} />}
            </div>
          </div>

          <div
            {...uiArea("library.sweep")}
            className={styles.shell}
            data-view={view}
            data-summary={summary && !current ? "true" : undefined}
          >
            <div className={styles.header}>
              <span className={styles.headerIcon}>
                <Sparkles size={17} strokeWidth={2} aria-hidden />
              </span>
              <span className={styles.headerTitle}>{t("title")}</span>
              {view === "deck" && state && (
                <button
                  type="button"
                  className={styles.filterChip}
                  title={t(filterKey(openedAge))}
                  disabled={busy}
                  onClick={cycleFilter}
                >
                  {t(filterKey(openedAge))}
                  <ChevronDown size={11} strokeWidth={2.2} aria-hidden />
                </button>
              )}
              <span className={styles.headerSpacer} />
              {view === "deck" && state && (
                <span className={styles.counter}>
                  {t("counter", { done: counter, total: total })}
                </span>
              )}
              <button
                type="button"
                className={styles.closeButton}
                aria-label={t("closeTitle")}
                title={t("closeTitle")}
                onClick={closeOrFinish}
              >
                <X size={15} strokeWidth={2} aria-hidden />
              </button>
            </div>

            {view === "deck" && state && (
              <div className={styles.segments} aria-hidden>
                {Array.from({ length: total }, (_, index) => {
                  const entry = decidedHistory[index];
                  const currentSegment = index === done && current !== null;
                  if (!entry && !currentSegment) {
                    return <span key={index} className={styles.segment} />;
                  }
                  if (!entry && currentSegment) {
                    return (
                      <span key={index} className={`${styles.segment} ${styles.segmentCurrent}`} />
                    );
                  }
                  const cls =
                    entry!.action === "trash" || entry!.action === "deleteNow"
                      ? styles.segmentTrash
                      : entry!.action === "cloud" || entry!.action === "favoriteOnly"
                        ? styles.segmentCloud
                        : styles.segmentKeep;
                  return <span key={index} className={`${styles.segment} ${cls}`} />;
                })}
              </div>
            )}

            {cloudNotice && (
              <div {...uiArea("library.sweepTrashNotice")} className={styles.notice} role="status">
                <span>
                  {cloudNotice.kind === "deleteNow"
                    ? t("trashCloudNoticeDelete")
                    : t("trashCloudNotice")}
                </span>
                <button
                  type="button"
                  className={styles.noticeButton}
                  onClick={() => setCloudNotice(null)}
                >
                  {t("noticeDismiss")}
                </button>
              </div>
            )}

            <div className={styles.shellBody}>
              {view === "intro" ? (
                <div className={styles.intro}>
                  <KaipuLogo use="wave" size={72} className={styles.introLogo} />
                  <h2 className={styles.introTitle}>
                    {t("introTitle", { count: queueCounts[age] })}
                  </h2>
                  <p className={styles.introBody}>{t("introBody")}</p>
                  {synced && <p className={styles.introSynced}>{t("introSynced")}</p>}
                  <div className={styles.filterOptions} role="group" aria-label={t("title")}>
                    {([30, 90, "all"] as const).map((filter) => (
                      <button
                        key={String(filter)}
                        type="button"
                        className={`${styles.filterOption} ${age === filter ? styles.filterOptionActive : ""}`}
                        aria-pressed={age === filter}
                        aria-label={`${t(introFilterKey(filter))}, ${t("introCount", { count: queueCounts[filter] })}`}
                        onClick={() => setAge(filter)}
                      >
                        <span className={styles.filterOptionTitle}>
                          {t(introFilterKey(filter))}
                        </span>
                        <span className={styles.filterOptionCount}>
                          {t("introCount", { count: queueCounts[filter] })}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className={styles.legend}>
                    <div className={styles.legendRow}>
                      <span className={`${styles.legendIcon} ${styles.legendTrash}`}>
                        <Trash2 size={13} strokeWidth={2} aria-hidden />
                      </span>
                      <span className={styles.legendName}>{t("legendTrash")}</span>
                      <span className={styles.legendSub}>{t("legendTrashSub")}</span>
                      <span className={styles.legendKey}>←</span>
                    </div>
                    <div className={styles.legendRow}>
                      <span className={`${styles.legendIcon} ${styles.legendKeep}`}>
                        <Check size={13} strokeWidth={2} aria-hidden />
                      </span>
                      <span className={styles.legendName}>{t("legendKeep")}</span>
                      <span className={styles.legendSub}>{t("legendKeepSub")}</span>
                      <span className={styles.legendKey}>→</span>
                    </div>
                    <div className={styles.legendRow}>
                      <span className={`${styles.legendIcon} ${styles.legendCloud}`}>
                        <CloudUpload size={13} strokeWidth={2} aria-hidden />
                      </span>
                      <span className={styles.legendName}>{t("legendCloud")}</span>
                      <span className={styles.legendSub}>{t("legendCloudSub")}</span>
                      <span className={styles.legendKey}>↑</span>
                    </div>
                    <div className={styles.legendRow}>
                      <span className={`${styles.legendIcon} ${styles.legendLater}`}>
                        <Clock size={13} strokeWidth={2} aria-hidden />
                      </span>
                      <span className={styles.legendName}>{t("legendLater")}</span>
                      <span className={styles.legendSub}>{t("legendLaterSub")}</span>
                      <span className={styles.legendKey}>↓</span>
                    </div>
                  </div>
                  <div className={styles.introSpacer} />
                  <button
                    type="button"
                    className={styles.startButton}
                    aria-busy={starting || undefined}
                    disabled={queueCounts[age] === 0 || starting}
                    onClick={() => void startSweep(age)}
                  >
                    {queueCounts[age] === 0 ? t("startEmpty") : t("start")}
                  </button>
                  <div className={styles.introKeys}>{t("introKeys")}</div>
                </div>
              ) : !current ? (
                <div className={styles.summary}>
                  <KaipuLogo use="done" size={96} className={styles.summaryLogo} />
                  {decisions.length === 0 ? (
                    <>
                      <h2 className={styles.summaryTitle}>{t("startEmpty")}</h2>
                      <div className={styles.summarySpacer} />
                      <div className={styles.summaryButtons}>
                        <button
                          type="button"
                          className={styles.summaryDone}
                          onClick={closeOrFinish}
                        >
                          {t("summaryDone")}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <h2 className={styles.summaryTitle}>{t("summaryTitle")}</h2>
                      <p className={styles.summaryBody}>
                        {t("summaryBody", { count: decisions.length })}
                      </p>
                      <div className={styles.summaryFreed}>
                        <span className={styles.summaryFreedValue}>
                          {formatSize(bytesFreedNow)}
                        </span>
                        <span className={styles.summaryFreedLabel}>{t("summaryFreedNow")}</span>
                        {bytesIn30Days > 0 && (
                          <span className={styles.summaryIn30}>
                            {t("summaryIn30Days", { size: formatSize(bytesIn30Days) })}
                          </span>
                        )}
                        {counts.trash > 0 && (
                          <button
                            type="button"
                            className={styles.summaryFreeNow}
                            onClick={() => setFreeNowConfirm(true)}
                          >
                            {t("summaryFreeItNow")}
                          </button>
                        )}
                      </div>
                      <div className={styles.summaryStats}>
                        <div className={styles.statRow}>
                          <span className={`${styles.statDot} ${styles.statDotTrash}`} />
                          <span className={styles.statLabel}>{t("summaryStatTrash")}</span>
                          <span className={styles.statValue}>{counts.trash}</span>
                        </div>
                        <div className={styles.statRow}>
                          <span className={`${styles.statDot} ${styles.statDotDeleted}`} />
                          <span className={styles.statLabel}>{t("summaryStatDeleted")}</span>
                          <span className={styles.statValue}>{counts.deleteNow}</span>
                        </div>
                        <div className={styles.statRow}>
                          <span className={`${styles.statDot} ${styles.statDotKept}`} />
                          <span className={styles.statLabel}>{t("summaryStatKept")}</span>
                          <span className={styles.statValue}>
                            {counts.keep + counts.favoriteOnly}
                          </span>
                        </div>
                        <div className={styles.statRow}>
                          <span className={`${styles.statDot} ${styles.statDotCloud}`} />
                          <span className={styles.statLabel}>{t("summaryStatCloud")}</span>
                          <span className={styles.statValue}>{counts.cloud}</span>
                        </div>
                      </div>
                      <div className={styles.summarySpacer} />
                      <div className={styles.summaryButtons}>
                        <button
                          type="button"
                          className={styles.summaryUndo}
                          disabled={decidedHistory.length === 0}
                          onClick={triggerUndo}
                        >
                          {t("summaryUndoLast")}
                        </button>
                        <button
                          type="button"
                          className={styles.summaryDone}
                          onClick={() => void finishSweep()}
                        >
                          {t("summaryDone")}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <>
                  <div className={styles.deckArea}>
                    <div className={styles.cardStack}>
                      {items[2] && (
                        <div className={`${styles.cardBase} ${styles.cardBack2}`} aria-hidden>
                          <SweepMedia
                            key={`${items[2].assetId}-back`}
                            item={items[2]}
                            video={videoByAsset.get(items[2].assetId)}
                          />
                        </div>
                      )}
                      {items[1] && (
                        <div className={`${styles.cardBase} ${styles.cardBack1}`} aria-hidden>
                          <SweepMedia
                            key={`${items[1].assetId}-back`}
                            item={items[1]}
                            video={videoByAsset.get(items[1].assetId)}
                          />
                        </div>
                      )}
                      <div
                        key={`${current.assetId}-card`}
                        className={`${styles.cardBase} ${styles.cardTop}`}
                        data-dragging={dragging || undefined}
                        data-leaving={leaving !== null || undefined}
                        data-enter={
                          !leaving && undoAnim === null && !reducedMotion ? "true" : undefined
                        }
                        data-hint={
                          history.length === 0 && !sheet && !inspect && !leaving && !reducedMotion
                            ? "true"
                            : undefined
                        }
                        data-undo={undoAnim?.action}
                        data-sweep-card="true"
                        style={topCardStyle()}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return;
                          if (
                            leavingTimerRef.current !== null ||
                            leaving ||
                            applying ||
                            sheet ||
                            inspect ||
                            freeNowConfirm ||
                            confirmRestart
                          ) {
                            return;
                          }
                          if (!current) return;
                          event.preventDefault();
                          pointerStartRef.current = {
                            x: event.clientX,
                            y: event.clientY,
                            item: current,
                          };
                          dragOffsetRef.current = { dx: 0, dy: 0 };
                          setDrag({ dx: 0, dy: 0 });
                          setDragging(true);
                        }}
                      >
                        <SweepMedia
                          key={`${current.assetId}-top`}
                          item={current}
                          video={currentVideo}
                          live
                          onDimensions={(width, height) =>
                            setDims((previous) => ({
                              ...previous,
                              [current.assetId]: { width, height },
                            }))
                          }
                        />
                        <div className={styles.cardScrim} aria-hidden />
                        <div className={styles.cardTopRow}>
                          <span className={styles.glassPill}>
                            <span
                              className={`${styles.ageDot} ${sweepAgeDays(current.createdAt, now) >= 90 ? styles.ageDotOld : ""}`}
                            />
                            {ageText(current.createdAt)}
                          </span>
                          <span className={`${styles.glassPill} ${styles.workspacePill}`}>
                            {(workspaceName || t("workspaceUnknown")).toUpperCase()}
                          </span>
                        </div>
                        <div className={styles.cardBottom}>
                          {currentHints.length > 0 && (
                            <div className={styles.cardHintLine}>
                              <Sparkles size={13} strokeWidth={2} aria-hidden />
                              <span>{currentHints.map((hint) => hintText(hint)).join(" · ")}</span>
                            </div>
                          )}
                          <h3 className={styles.cardTitle}>{current.title || t("untitled")}</h3>
                          <div className={styles.cardMeta}>
                            <span className={styles.cardMetaKind}>{kindText(current.kind)}</span>
                            {dimensionsOf(current) && <span>{dimensionsOf(current)}</span>}
                            {currentVideo && currentVideo.durationSeconds > 0 && (
                              <span>{formatDuration(currentVideo.durationSeconds)}</span>
                            )}
                            <span>{formatSize(current.sizeBytes)}</span>
                            {current.inCloud && (
                              <span className={styles.alsoCloud}>
                                <CloudUpload size={10} strokeWidth={2.2} aria-hidden />
                                {t("alsoInCloud")}
                              </span>
                            )}
                          </div>
                        </div>
                        <span
                          className={`${styles.stamp} ${styles.stampKeep}`}
                          style={{ opacity: stampOpacity("keep") }}
                        >
                          {t("stampKeep")}
                        </span>
                        <span
                          className={`${styles.stamp} ${styles.stampTrash}`}
                          style={{ opacity: stampOpacity("trash") }}
                        >
                          {t("stampTrash")}
                        </span>
                        <span
                          className={`${styles.stamp} ${favouriteStamp ? styles.stampFavourite : styles.stampCloud}`}
                          style={{ opacity: stampOpacity("cloud") }}
                        >
                          {favouriteStamp ? t("stampFavourite") : t("stampCloud")}
                        </span>
                        <span
                          className={`${styles.stamp} ${styles.stampLater}`}
                          style={{ opacity: stampOpacity("later") }}
                        >
                          {t("stampLater")}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className={styles.actions}>
                    <div className={styles.actionRow}>
                      <button
                        type="button"
                        className={`${styles.roundButton} ${styles.roundUndo}`}
                        aria-label={t("actionUndo")}
                        title={t("actionUndoHint")}
                        disabled={history.length === 0 || busy}
                        onClick={triggerUndo}
                      >
                        <Undo2 size={16} strokeWidth={2} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={`${styles.roundButton} ${styles.roundTrash}`}
                        aria-label={t("actionTrash")}
                        title={t("actionTrashHint")}
                        disabled={busy}
                        onClick={() => triggerDecision("trash", current)}
                      >
                        <Trash2 size={23} strokeWidth={2} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={`${styles.roundButton} ${styles.roundCloud}`}
                        aria-label={favouriteStamp ? t("actionFavourite") : t("actionCloud")}
                        title={favouriteStamp ? t("actionFavouriteHint") : t("actionCloudHint")}
                        disabled={busy}
                        onClick={() => triggerCloud(current)}
                      >
                        <CloudUpload size={20} strokeWidth={2} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={`${styles.roundButton} ${styles.roundKeep}`}
                        aria-label={t("actionKeep")}
                        title={t("actionKeepHint")}
                        disabled={busy}
                        onClick={() => triggerDecision("keep", current)}
                      >
                        <Check size={25} strokeWidth={2} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={`${styles.roundButton} ${styles.roundNow}`}
                        aria-label={t("actionDeleteNow")}
                        title={t("actionDeleteNowHint")}
                        disabled={busy}
                        onClick={() => triggerDecision("deleteNow", current)}
                      >
                        <Zap size={16} strokeWidth={2} aria-hidden />
                      </button>
                    </div>
                    <div className={styles.actionLabels} aria-hidden>
                      <span className={`${styles.actionLabel} ${styles.actionLabelUndo}`}>
                        {t("labelUndo")}
                      </span>
                      <span className={`${styles.actionLabel} ${styles.actionLabelTrash}`}>
                        {t("labelTrash")}
                      </span>
                      <span className={`${styles.actionLabel} ${styles.actionLabelCloud}`}>
                        {favouriteStamp ? t("labelFavourite") : t("labelCloud")}
                      </span>
                      <span className={`${styles.actionLabel} ${styles.actionLabelKeep}`}>
                        {t("labelKeep")}
                      </span>
                      <span className={`${styles.actionLabel} ${styles.actionLabelNow}`}>
                        {t("labelDeleteNow")}
                      </span>
                    </div>
                    <div className={styles.keysHint}>{t("keysHint")}</div>
                  </div>
                </>
              )}
            </div>

            {sheet && sheetItem && sheetMode && (
              <SweepCloudSheet
                mode={sheetMode}
                kind={sheetItem.kind}
                missingBytes={sheetMissingBytes}
                readiness={cloud.readiness}
                onClose={() => {
                  setSheet(null);
                  rootRef.current?.focus({ preventScroll: true });
                }}
                onDecide={(action) => {
                  decideFromSheet(sheetItem, sheetMode, action);
                }}
                onSwitchManual={() => commands.switchManual(workspaceId)}
                onRefreshQuota={() => void cloud.refreshQuota()}
              />
            )}
          </div>

          <div {...uiArea("library.sweepRight")} className={styles.sideColumn}>
            <div className={`${styles.strip} ${styles.stripDashed}`}>
              <div className={styles.stripLabelRow}>
                <CloudUpload size={14} strokeWidth={2} aria-hidden />
                <span className={styles.stripLabel}>{t("zoneCloud")}</span>
                <span className={cloudOn ? styles.pillOn : styles.pillOff}>
                  {cloudOn ? t("zoneCloudOn") : t("zoneCloudOff")}
                </span>
              </div>
              <div className={styles.stripSub} style={{ marginTop: 8 }}>
                {t("zoneCloudFavourites", { count: counts.cloud })}
              </div>
              <div className={styles.stripSub}>
                {cloudUsed !== null
                  ? t(bytesToUpload > 0 ? "spaceUsedAfter" : "spaceUsed", {
                      size: formatSize(cloudUsed),
                    })
                  : cloudRemaining !== null
                    ? t(bytesToUpload > 0 ? "spaceLeftAfter" : "spaceLeft", {
                        size: formatSize(cloudRemaining),
                      })
                    : t("spaceUnknown")}
              </div>
              {cloudOn && <div className={styles.stripSub}>{t("uploadsOnClose")}</div>}
            </div>
            <div
              className={`${styles.zone} ${styles.zoneKeep}`}
              data-active={keepZoneActive || undefined}
            >
              <div className={styles.zoneLabelRow}>
                <Check size={15} strokeWidth={2} aria-hidden />
                <span className={styles.zoneLabel}>{t("zoneKeep")}</span>
              </div>
              <div className={styles.zoneCount}>{counts.keep + counts.favoriteOnly}</div>
              <div className={styles.zoneSub}>
                {t("zoneKeepSub")}
                {counts.favoriteOnly > 0 && (
                  <>
                    <br />
                    <span className={styles.zoneSubFaint}>
                      {t("zoneKeepFavourite", { count: counts.favoriteOnly })}
                    </span>
                  </>
                )}
              </div>
              <div className={styles.zonePile}>
                {keepPile.map((item, index, list) => (
                  <MiniCard
                    key={`${item.assetId}-${index}`}
                    video={videoByAsset.get(item.assetId)}
                    index={index}
                    count={list.length}
                  />
                ))}
              </div>
              <div className={styles.zoneArrow}>{t("zoneKeepArrow")}</div>
              {burst && burst.action === "keep" && !reducedMotion && (
                <Burst action={burst.action} nonce={burst.nonce} />
              )}
            </div>
          </div>

          {inspect && current && (
            <div
              {...uiArea("library.sweepInspect")}
              className={styles.inspectLayer}
              onClick={() => setInspect(false)}
            >
              <div className={styles.inspectPreview}>
                <SweepMedia
                  key={`${current.assetId}-inspect`}
                  item={current}
                  video={currentVideo}
                  live
                  variant="inspect"
                  onDimensions={(width, height) =>
                    setDims((previous) => ({
                      ...previous,
                      [current.assetId]: { width, height },
                    }))
                  }
                />
              </div>
              <div className={styles.inspectDetails} onClick={(event) => event.stopPropagation()}>
                <div
                  className={`${styles.inspectAge} ${sweepAgeDays(current.createdAt, now) >= 90 ? styles.inspectAgeOld : ""}`}
                >
                  {ageText(current.createdAt).toUpperCase()}
                </div>
                <h2 className={styles.inspectTitle}>{current.title || t("untitled")}</h2>
                {currentHints.length > 0 && (
                  <div className={styles.inspectHint}>
                    <Sparkles size={13} strokeWidth={2} aria-hidden />
                    <span>{currentHints.map((hint) => hintText(hint)).join(" · ")}</span>
                  </div>
                )}
                <div className={styles.inspectRows}>
                  <div className={styles.inspectRow}>
                    <span className={styles.inspectKey}>{t("inspectType")}</span>
                    <span className={styles.inspectValue}>{kindText(current.kind)}</span>
                  </div>
                  <div className={styles.inspectRow}>
                    <span className={styles.inspectKey}>{t("inspectCaptured")}</span>
                    <span className={styles.inspectValue}>
                      {calendarDate(current.createdAt, locale)}
                    </span>
                  </div>
                  <div className={styles.inspectRow}>
                    <span className={styles.inspectKey}>{t("inspectSize")}</span>
                    <span className={styles.inspectValue}>{formatSize(current.sizeBytes)}</span>
                  </div>
                  {dimensionsOf(current) && (
                    <div className={styles.inspectRow}>
                      <span className={styles.inspectKey}>{t("inspectDimensions")}</span>
                      <span className={styles.inspectValue}>{dimensionsOf(current)}</span>
                    </div>
                  )}
                  {currentVideo && currentVideo.durationSeconds > 0 && (
                    <div className={styles.inspectRow}>
                      <span className={styles.inspectKey}>{t("inspectDuration")}</span>
                      <span className={styles.inspectValue}>
                        {formatDuration(currentVideo.durationSeconds)}
                      </span>
                    </div>
                  )}
                  <div className={styles.inspectRow}>
                    <span className={styles.inspectKey}>{t("inspectWorkspace")}</span>
                    <span className={styles.inspectValue}>
                      {workspaceName || t("workspaceUnknown")}
                    </span>
                  </div>
                  <div className={styles.inspectRow}>
                    <span className={styles.inspectKey}>{t("inspectFrom")}</span>
                    <span className={styles.inspectValue}>{fromOf(current)}</span>
                  </div>
                </div>
                <div className={styles.inspectActions}>
                  <button
                    type="button"
                    className={`${styles.roundButton} ${styles.roundTrash}`}
                    style={{ width: 56, height: 56 }}
                    aria-label={t("actionTrash")}
                    title={t("actionTrashHint")}
                    disabled={busy}
                    onClick={(event) => {
                      event.stopPropagation();
                      triggerDecision("trash", current);
                    }}
                  >
                    <Trash2 size={22} strokeWidth={2} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className={`${styles.roundButton} ${styles.roundCloud}`}
                    style={{ width: 46, height: 46 }}
                    aria-label={favouriteStamp ? t("actionFavourite") : t("actionCloud")}
                    title={favouriteStamp ? t("actionFavouriteHint") : t("actionCloudHint")}
                    disabled={busy}
                    onClick={(event) => {
                      event.stopPropagation();
                      triggerCloud(current);
                    }}
                  >
                    <CloudUpload size={19} strokeWidth={2} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className={`${styles.roundButton} ${styles.roundKeep}`}
                    style={{ width: 56, height: 56 }}
                    aria-label={t("actionKeep")}
                    title={t("actionKeepHint")}
                    disabled={busy}
                    onClick={(event) => {
                      event.stopPropagation();
                      triggerDecision("keep", current);
                    }}
                  >
                    <Check size={23} strokeWidth={2} aria-hidden />
                  </button>
                </div>
                <div className={styles.inspectKeys}>
                  {t("inspectBack")}
                  <br />
                  {t("inspectArrows")}
                </div>
              </div>
            </div>
          )}

          {burst && !reducedMotion && <Burst action={burst.action} nonce={burst.nonce} floating />}

          {(freeNowConfirm || confirmRestart !== null) && (
            <div className={styles.confirmScrim}>
              <div
                {...uiArea("library.sweepFreeNowDialog")}
                className={styles.confirmDialog}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="sweep-confirm-title"
                data-sweep-modal="true"
              >
                <h2 id="sweep-confirm-title" className={styles.confirmTitle}>
                  {freeNowConfirm ? t("freeNowTitle") : t("restartTitle")}
                </h2>
                <p className={styles.confirmBody}>
                  {freeNowConfirm
                    ? t("freeNowBody", { count: counts.trash })
                    : t("restartBody", { count: decisions.length })}
                </p>
                <div className={styles.confirmActions}>
                  <button
                    type="button"
                    className={styles.confirmCancel}
                    autoFocus
                    onClick={() => {
                      setFreeNowConfirm(false);
                      setConfirmRestart(null);
                      rootRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    {freeNowConfirm ? t("freeNowCancel") : t("sheetCancel")}
                  </button>
                  <button
                    type="button"
                    className={styles.confirmDanger}
                    onClick={() => {
                      if (freeNowConfirm) {
                        setFreeNowConfirm(false);
                        void finishSweep({ trashAsDeleteNow: true });
                      } else if (confirmRestart !== null) {
                        restartWithFilter(confirmRestart);
                      }
                    }}
                  >
                    {freeNowConfirm ? t("freeNowConfirm") : t("restartConfirm")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function MiniCard({
  video,
  index,
  count,
}: {
  video?: LibraryVideo;
  index: number;
  count: number;
}): React.JSX.Element {
  const rotations = [-9, 6, -3, 10];
  return (
    <span
      className={styles.mini}
      style={{
        left: 72 + (index - (count - 1) / 2) * 20,
        top: 4 + (index % 2) * 5,
        transform: `rotate(${rotations[index % 4]}deg)`,
      }}
      aria-hidden
    >
      {video?.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" /> : null}
    </span>
  );
}

function Burst({
  action,
  nonce,
  floating = false,
}: {
  action: SweepAction;
  nonce: number;
  floating?: boolean;
}): React.JSX.Element {
  const color =
    action === "trash" || action === "deleteNow"
      ? "#f6055c"
      : action === "keep"
        ? "#35f2c4"
        : "#fff";
  return (
    <div
      className={styles.burst}
      data-floating={floating || undefined}
      aria-hidden
      style={floating ? { position: "fixed", left: "50%", top: "46%" } : undefined}
    >
      {Array.from({ length: 16 }, (_, index) => {
        const angle = (index / 16) * Math.PI * 2 + (nonce % 5) * 0.3;
        const radius = 62 + (index % 4) * 22;
        return (
          <span
            key={`${nonce}-${index}`}
            className={styles.particle}
            style={
              {
                background: index % 4 === 3 ? "#fff" : color,
                width: index % 3 ? 7 : 10,
                height: index % 3 ? 7 : 4,
                borderRadius: index % 2 ? "50%" : 2,
                "--dx": `${Math.round(Math.cos(angle) * radius)}px`,
                "--dy": `${Math.round(Math.sin(angle) * radius)}px`,
                "--r": `${index * 47}deg`,
              } as React.CSSProperties
            }
          />
        );
      })}
    </div>
  );
}
