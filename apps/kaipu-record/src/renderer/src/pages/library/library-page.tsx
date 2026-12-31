import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowUpDown,
  Check,
  Library,
  LayoutGrid,
  LayoutList,
  AlertTriangle,
  RefreshCw,
  Search,
  SquareCheck,
  Star,
  Tags,
} from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { formatBytesDecimal } from "@kaipu/domain/constants";
import { isWindowsHost } from "@renderer/features/shortcuts/host-platform";
import * as stylex from "@stylexjs/stylex";
import { SearchInput } from "@kaipu/ui";
import { Button } from "@kaipu/ui";
import { VideoCard } from "@renderer/features/library/components/video-card";
import { ReadyCopyCard } from "@renderer/features/library/components/ready-copy-card";
import { VideoRow } from "@renderer/features/library/components/video-row";
import { TrashConfirmDialog } from "@renderer/features/library/components/trash-confirm-dialog";
import { SortMenu } from "@renderer/features/library/components/sort-menu";
import { FilterChip } from "@renderer/features/library/components/filter-chip";
import { TagPanel, type TagPanelTab } from "@renderer/features/library/components/tag-panel";
import { useLocalLibrary } from "@renderer/features/library/hooks/use-local-library";
import { useLibraryFilters } from "@renderer/features/library/hooks/use-library-filters";
import { useRememberedScroll } from "@renderer/features/library/hooks/use-remembered-scroll";
import { useOptionalWorkspaces } from "@renderer/features/workspaces/workspaces-context";
import { resolveTags, useTags } from "@renderer/features/library/hooks/use-tags";
import { TagChip } from "@renderer/features/library/tags/tag-chip";
import { buildLineage, editBadge } from "@renderer/features/library/lineage";
import { canOpenInEditor, useOpenInEditor } from "@renderer/features/editor/open-in-editor";
import { preparePath } from "@renderer/features/prepare/prepare-path";
import { asPreparable } from "@renderer/features/prepare/use-prepare-copy";
import { copyDestinationOf } from "@renderer/features/prepare/copy-destination";
import {
  dismissReadyCard,
  markCopySeen,
  noteCopyActedOn,
  noteReadyCardsShown,
  readyCards,
  type ReadyCopy,
  unseenCopyIds,
  useReadyCopies,
} from "@renderer/features/video-editor/export/ready-copies";
import { ReconcileBanner } from "@renderer/features/library/reconcile/reconcile-banner";
import { WorkspaceNotConnectedNotice } from "@renderer/features/workspaces/not-connected-notice";
import { ItemMoveMenu } from "@renderer/features/workspaces/move/item-move-menu";
import { SelectionBar } from "@renderer/features/workspaces/move/selection-bar";
import { useMoveItems } from "@renderer/features/workspaces/move/use-move-items";
import { useMoveUi } from "@renderer/features/workspaces/move/move-store";
import { notMovableReason } from "@renderer/features/workspaces/move/move-flow";
import { useLibrarySelection } from "@renderer/features/library/hooks/use-library-selection";
import type { ItemSelection } from "@renderer/features/library/components/select-check";
import type { CloudItemAction, LibraryVideo } from "@renderer/features/library/types";
import { useCloudTransfers, uploadFitFor } from "@renderer/features/transfers/use-cloud-transfers";
import {
  attachTransfers,
  canStartDownload,
  canStartUpload,
} from "@renderer/features/transfers/transfer-state";
import { useTransferCommands } from "@renderer/features/transfers/use-transfer-commands";
import { QuotaBar } from "@renderer/features/transfers/quota-bar";
import { TransfersPanel } from "@renderer/features/transfers/transfers-panel";
import { TransferAnnouncer } from "@renderer/features/transfers/transfer-announcer";
import { isTransferBadgeState } from "@shared/cloud-transfers-selectors";
import { useFlag } from "@renderer/features/analytics/use-flag";
import { LibrarySweep } from "@renderer/features/sweep/library-sweep";
import styles from "./library-page.module.css";
import { uiArea } from "@renderer/lib/ui-area";
import { SyncedLibraryNotice } from "@renderer/features/library/synced-library-notice";

/** The search field's share of the toolbar, moved out of the module: the shared
 *  SearchInput takes StyleX styles, not a className. */
const sxLibrary = stylex.create({
  search: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
  },
});

/** Whether an item can be checked in select mode and moved (cloud-only and unreadable cannot). */
const canMove = (video: LibraryVideo): boolean => notMovableReason(video) === null;

export function LibraryPage(): React.JSX.Element {
  const t = useTranslations("library");
  const tMove = useTranslations("move");
  const tCopy = useTranslations("backgroundCopy");
  const tTransfers = useTranslations("transfers");
  const navigate = useNavigate();
  const { openItem } = useOpenInEditor();
  const sweepFlag = useFlag("library-sweep");
  const {
    videos: localVideos,
    isLoading,
    isRefreshing,
    isCheckingFolder,
    hasError,
    refresh,
    sync,
    remove,
    removeNow,
    setTags,
  } = useLocalLibrary({ poll: true });
  const cloud = useCloudTransfers({ items: localVideos });
  const videos = useMemo(
    () => attachTransfers(localVideos, cloud.transfers),
    [localVideos, cloud.transfers],
  );
  const commands = useTransferCommands();
  const [transfersOpen, setTransfersOpen] = useState(false);
  const cloudEntitlements =
    cloud.auth.kind === "signed-in"
      ? cloud.auth.entitlements
      : cloud.auth.kind === "unknown"
        ? (cloud.auth.entitlements ?? null)
        : null;
  const showCloudHeader =
    cloud.flagOn &&
    cloud.authResolved &&
    cloudEntitlements?.features.cloudUploads === true &&
    cloud.capacity.kind !== "beta-unavailable" &&
    cloud.capacity.kind !== "signed-out";
  const transferBadge = cloud.transfers.filter((transfer) =>
    isTransferBadgeState(transfer.state),
  ).length;
  const tagApi = useTags();
  const workspaceId = useOptionalWorkspaces()?.active?.id ?? "";
  // Outside videos come in through Export, the door for any video: the Library only lists.
  const canShowVaultBanner = hasError && videos.length > 0;
  // Built from the unfiltered `videos`, not `visibleItems`: an export filtered out of
  // the current view must still count toward its source's badge.
  const lineage = useMemo(() => buildLineage(videos), [videos]);
  const showFullPageError = hasError && videos.length === 0;
  // NIW2-586: finished copies not opened yet — a chip by the title, and their cards outlined.
  // Only those still in the Library count (a deleted copy has nothing to point at).
  const readyCopies = useReadyCopies();
  const unseenCopies = useMemo(() => unseenCopyIds(readyCopies), [readyCopies]);
  const unseenCount = videos.filter((v) => unseenCopies.has(v.assetId)).length;
  // What the runner knew about each finished copy (its destination, its size), by asset id.
  const readyInfo = useMemo(
    () => new Map<string, ReadyCopy>(readyCopies.copies.map((c) => [c.assetId, c])),
    [readyCopies],
  );
  const {
    kindFilter,
    storageFilter,
    sortKey,
    searchTerm,
    favoritesOnly,
    setFavoritesOnly,
    setKindFilter,
    setStorageFilter,
    setSortKey,
    setSearchTerm,
    selectedTags,
    toggleTag,
    visibleItems,
    counts,
    kindCounts,
    favoriteCount,
    tagsInUse,
    tagFacetCounts,
    hasActiveFilters,
    clearFilters,
    layout: view,
    setLayout: setView,
    viewKey,
  } = useLibraryFilters(videos, tagApi.tags, workspaceId);

  // What the summary line says is narrowing the list, so changed counts read as
  // "filtered", not "files went missing".
  const activeFilterNames = [
    ...(kindFilter === "recording" ? [t("filterNameRecordings")] : []),
    ...(kindFilter === "screenshot" ? [t("filterNameScreenshots")] : []),
    ...(storageFilter === "local" ? [t("storageLocal")] : []),
    ...(storageFilter === "cloud" ? [t("storageCloud")] : []),
    ...(favoritesOnly ? [t("filterFavorites")] : []),
    ...selectedTags.flatMap((id) => {
      const tag = tagApi.byId.get(id);
      return tag ? [`#${tag.slug}`] : [];
    }),
    ...(searchTerm.trim() ? [`"${searchTerm.trim()}"`] : []),
  ];

  // Select mode and "Move to" (spec decisions 13 and 20, features/moving-items-between-workspaces).
  // The selection follows the order on screen and clears whenever the search, a chip or the sort
  // changes.
  const selectionKey = JSON.stringify([
    kindFilter,
    storageFilter,
    sortKey,
    searchTerm,
    selectedTags,
    favoritesOnly,
  ]);
  const selection = useLibrarySelection(visibleItems, selectionKey, canMove);
  const move = useMoveItems();
  const { progress: moveProgress } = useMoveUi();
  const runMove = async (items: LibraryVideo[], target: string | "new"): Promise<void> => {
    const result = await move({ items, target, library: videos });
    if (!result || !selection.active) return;
    // What stayed stays selected, so a retry is one click.
    const stayed = new Set([...result.failed.map((f) => f.id), ...result.skipped]);
    selection.replace(items.filter((v) => v.id !== null && stayed.has(v.id)).map((v) => v.assetId));
  };
  const selectionFor = (video: LibraryVideo): ItemSelection | undefined => {
    if (!selection.active) return undefined;
    const blocked = notMovableReason(video);
    return {
      checked: selection.isChecked(video.assetId),
      disabledReason:
        blocked === "cloud"
          ? tMove("notMovableCloud")
          : blocked === "record"
            ? tMove("notMovableRecord")
            : blocked === "still-copying"
              ? tMove("notMovableStillCopying")
              : blocked === "evicted"
                ? tMove("notMovableEvicted")
                : null,
      label: tMove("selectItem", { title: video.title || t("untitled") }),
      onToggle: (range) => selection.toggle(video.assetId, range),
    };
  };
  const moveMenuFor = (video: LibraryVideo): React.ReactNode =>
    selection.active ? undefined : (
      <ItemMoveMenu item={video} onPick={(target) => void runMove([video], target)} />
    );

  const cloudActionFor = (video: LibraryVideo): CloudItemAction | undefined => {
    if (!cloud.flagOn || video.transfer.state !== "idle") return undefined;
    if (canStartDownload(video, cloud.readiness, cloud.downloadReady)) {
      return {
        kind: "download",
        label: tTransfers("download"),
        onClick: () => void commands.download(video.assetId),
      };
    }
    if (canStartUpload(video, cloud.readiness) && video.id !== null) {
      const fit = uploadFitFor(video, cloud.usage);
      const blocked =
        fit.kind === "too-big"
          ? tTransfers("errorFileTooLarge")
          : fit.kind === "over-quota"
            ? tTransfers("errorQuotaExceeded", { missing: formatBytesDecimal(fit.missingBytes) })
            : null;
      return {
        kind: "upload",
        label: tTransfers("upload"),
        title: blocked ?? tTransfers("upload"),
        disabled: blocked !== null,
        onClick: () => void commands.upload(video.id!, video.assetId),
      };
    }
    return undefined;
  };

  // A copy that just finished leads the grid as a "Ready to upload" card, newest first, in
  // place of its regular card — until it is opened, its card is closed, or the user leaves
  // the Library (`retireReadyCards`) after the card was on screen. Only copies the current
  // filters show, and only in the grid: a card noted shown here is one the user could see.
  const leading = useMemo(() => {
    // Select mode lists every item in plain order: a shift-click range follows what is shown.
    if (selection.active) return [];
    const visible = new Map(visibleItems.map((v) => [v.assetId, v]));
    return readyCards(readyCopies).flatMap((copy) => {
      const video = visible.get(copy.assetId);
      return video ? [{ video, copy }] : [];
    });
  }, [readyCopies, visibleItems, selection.active]);
  const leadingIds = new Set(leading.map(({ video }) => video.assetId));
  // The detail page's "N of M" and previous/next walk the list as displayed: the ready
  // cards first in the grid, then the rest, in the active filter and sort.
  const displayedIds =
    view === "grid"
      ? [
          ...leading.map(({ video }) => video.assetId),
          ...visibleItems.filter((v) => !leadingIds.has(v.assetId)).map((v) => v.assetId),
        ]
      : visibleItems.map((v) => v.assetId);
  const openDetail = (assetId: string): void => {
    void navigate(`/library/${assetId}`, { state: { order: displayedIds } });
  };
  const leadingKey = leading.map(({ video }) => video.assetId).join("\n");
  useEffect(() => {
    if (view === "grid" && leadingKey) noteReadyCardsShown(leadingKey.split("\n"));
  }, [view, leadingKey]);

  // A 0-height marker right above the sticky bar: once it scrolls out of view the
  // bar is stuck, and gets a divider so the cards do not run into the filters.
  const stuckSentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const marker = stuckSentinel.current;
    if (!marker || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry!.isIntersecting));
    observer.observe(marker);
    return () => observer.disconnect();
  }, []);
  useRememberedScroll(
    stuckSentinel,
    workspaceId,
    !isLoading && tagApi.loaded && visibleItems.length > 0,
    viewKey,
  );

  // The tag drawer: open on an item (by asset id, so it survives a rescan) or on
  // the "all tags" tab alone. The item is looked up in `videos`, not
  // `visibleItems`, so un-tagging it out of a tag filter keeps it in the drawer.
  const [tagDrawer, setTagDrawer] = useState<{ assetId: string | null; tab: TagPanelTab } | null>(
    null,
  );
  const taggingId = tagDrawer?.assetId ?? null;
  const tagging = taggingId ? (videos.find((v) => v.assetId === taggingId) ?? null) : null;
  const closeTagPanel = useCallback(() => setTagDrawer(null), []);
  // A re-list can mark the item being tagged while its drawer is open: it is read-only then.
  const taggingBlocked = tagging !== null && (tagging.notInLibrary || tagging.stillCopying);
  useEffect(() => {
    if (taggingBlocked) setTagDrawer(null);
  }, [taggingBlocked]);
  const openTagPanel = (assetId: string): void => setTagDrawer({ assetId, tab: "item" });
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    assetId: string;
    title: string;
    hasCloudCopy: boolean;
  } | null>(null);

  const confirmTrash = async (): Promise<void> => {
    const target = pendingDelete;
    if (!target) return;
    await remove({ id: target.id, assetId: target.assetId, title: target.title });
    setPendingDelete(null);
  };

  const confirmDeleteNow = async (): Promise<void> => {
    const target = pendingDelete;
    if (!target) return;
    await removeNow({ id: target.id, assetId: target.assetId, title: target.title });
    setPendingDelete(null);
  };

  return (
    <div {...uiArea("library.page")} className={styles.page}>
      <WorkspaceNotConnectedNotice ui={uiArea("library.workspaceNotice")} />
      <div className={styles.pageHeader}>
        <div className={styles.pageHeaderText}>
          <div className={styles.pageTitleRow}>
            <h1 className={styles.pageTitle}>{t("title")}</h1>
            {unseenCount > 0 && (
              <span className={styles.copiesReady} role="status">
                <Check size={12} strokeWidth={2.4} aria-hidden />
                {tCopy("libraryChip", { count: unseenCount })}
              </span>
            )}
            <SyncedLibraryNotice checking={isCheckingFolder === true} />
          </div>
        </div>
        <div className={styles.headerActions}>
          {sweepFlag && <LibrarySweep videos={videos} cloud={cloud} refresh={refresh} />}
          {showCloudHeader && (
            <>
              <QuotaBar
                view={cloud.capacity}
                refreshing={cloud.refreshing}
                onRefresh={() => void cloud.refreshQuota()}
                onSignIn={() => navigate("/sign-in", { state: { from: "/library" } })}
              />
              <button
                {...uiArea("library.transfersButton")}
                className={styles.headerSyncButton}
                type="button"
                aria-expanded={transfersOpen}
                title={tTransfers("open")}
                onClick={() => setTransfersOpen((open) => !open)}
              >
                <ArrowUpDown size={15} strokeWidth={1.8} />
                {tTransfers("open")}
                {transferBadge > 0 && (
                  <span
                    className={styles.transferBadge}
                    aria-label={tTransfers("badgeLabel", { count: transferBadge })}
                  >
                    {transferBadge}
                  </span>
                )}
              </button>
            </>
          )}
          <button
            className={styles.headerSyncButton}
            type="button"
            aria-pressed={selection.active}
            onClick={() => (selection.active ? selection.stop() : selection.start())}
          >
            <SquareCheck size={15} strokeWidth={1.8} />
            {selection.active ? tMove("selectDone") : tMove("select")}
          </button>
          <button
            className={styles.headerSyncButton}
            title={t("rescan")}
            type="button"
            onClick={() => void sync()}
          >
            <RefreshCw
              size={15}
              strokeWidth={1.8}
              className={isLoading || isRefreshing ? styles.spinning : undefined}
            />
            {t("sync")}
          </button>
        </div>
      </div>

      {/* Search, filters and the summary stay in view while the collection scrolls
          under them; the title above scrolls away to leave room. */}
      <div ref={stuckSentinel} aria-hidden />
      <div className={styles.stickyBar} data-stuck={stuck}>
        <div {...uiArea("library.toolbar")} className={styles.toolbar}>
          <SearchInput
            placeholder={t("searchPlaceholder")}
            value={searchTerm}
            onSearch={setSearchTerm}
            icon={<Search size={14} strokeWidth={1.8} />}
            style={sxLibrary.search}
          />
          <SortMenu ui={uiArea("library.sortMenu")} sort={sortKey} onChange={setSortKey} />
          <div className={styles.viewToggle}>
            <button
              className={styles.viewToggleButton}
              data-active={view === "grid"}
              onClick={() => setView("grid")}
              title={t("galleryView")}
              type="button"
            >
              <LayoutGrid size={15} strokeWidth={1.8} />
            </button>
            <button
              className={styles.viewToggleButton}
              data-active={view === "list"}
              onClick={() => setView("list")}
              title={t("listView")}
              type="button"
            >
              <LayoutList size={15} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        <div className={styles.filterRow}>
          <div
            {...uiArea("library.kindFilter")}
            className={styles.filterGroup}
            role="group"
            aria-label={t("filterKind")}
          >
            <span className={styles.groupLabel} title={t("filterKindHint")}>
              {t("filterKind")}
            </span>
            <FilterChip active={kindFilter === "all"} onClick={() => setKindFilter("all")}>
              {t("kindAll", { count: kindCounts.all })}
            </FilterChip>
            <FilterChip
              active={kindFilter === "recording"}
              empty={kindCounts.recording === 0}
              onClick={() => setKindFilter("recording")}
            >
              {t("kindRecordings", { count: kindCounts.recording })}
            </FilterChip>
            <FilterChip
              active={kindFilter === "screenshot"}
              empty={kindCounts.screenshot === 0}
              onClick={() => setKindFilter("screenshot")}
            >
              {t("kindScreenshots", { count: kindCounts.screenshot })}
            </FilterChip>
          </div>

          <div
            {...uiArea("library.storageFilter")}
            className={styles.filterGroup}
            role="group"
            aria-label={t("filterStorage")}
          >
            <span
              className={styles.groupLabel}
              title={t(isWindowsHost() ? "filterStorageHintWindows" : "filterStorageHint")}
            >
              {t("filterStorage")}
            </span>
            <FilterChip active={storageFilter === "all"} onClick={() => setStorageFilter("all")}>
              {t("storageAll")}
            </FilterChip>
            <FilterChip
              active={storageFilter === "local"}
              empty={counts.local === 0}
              onClick={() => setStorageFilter("local")}
            >
              <span className={styles.storageDotChip} data-cloud="false" />
              {t("storageLocal")}
              <span className={styles.tagCount}>{counts.local}</span>
            </FilterChip>
            <FilterChip
              active={storageFilter === "cloud"}
              empty={counts.cloud === 0}
              onClick={() => setStorageFilter("cloud")}
            >
              <span className={styles.storageDotChip} data-cloud="true" />
              {t("storageCloud")}
              <span className={styles.tagCount}>{counts.cloud}</span>
            </FilterChip>
          </div>

          <div
            {...uiArea("library.favoriteFilter")}
            className={styles.filterGroup}
            role="group"
            aria-label={t("filterFavorites")}
          >
            <FilterChip
              active={favoritesOnly}
              empty={favoriteCount === 0}
              onClick={() => setFavoritesOnly(!favoritesOnly)}
            >
              <Star size={13} strokeWidth={1.8} aria-hidden />
              {t("favoritesChip", { count: favoriteCount })}
            </FilterChip>
          </div>
        </div>

        <div className={styles.filterRow}>
          <div
            {...uiArea("library.tagFilter")}
            className={styles.tagGroup}
            role="group"
            aria-label={t("filterTags")}
          >
            <span className={styles.groupLabel} title={t("filterTagsHint")}>
              {t("filterTags")}
            </span>
            {/* At the start of the row so it never moves as tags come and go. */}
            <button
              type="button"
              className={styles.manageTags}
              aria-label={t("tagsManage")}
              title={t("tagsManage")}
              onClick={() => setTagDrawer({ assetId: null, tab: "all" })}
            >
              <Tags size={14} strokeWidth={1.8} />
            </button>
            {/* One line that scrolls sideways when the tags outgrow it. */}
            <div className={styles.tagScroller}>
              {tagsInUse.length === 0 ? (
                <span className={styles.groupEmpty}>{t("filterTagsEmpty")}</span>
              ) : (
                tagsInUse.map((tag) => (
                  <FilterChip
                    key={tag.id}
                    active={selectedTags.includes(tag.id)}
                    empty={(tagFacetCounts.get(tag.id) ?? 0) === 0}
                    onClick={() => toggleTag(tag.id)}
                  >
                    <TagChip name={tag.name} color={tag.color} />
                    <span className={styles.tagCount}>{tagFacetCounts.get(tag.id) ?? 0}</span>
                  </FilterChip>
                ))
              )}
            </div>
          </div>
        </div>

        <ReconcileBanner ui={uiArea("library.reconcileBanner")} />

        {canShowVaultBanner && (
          <div className={styles.vaultBanner} role="status" aria-live="polite">
            <AlertTriangle size={14} strokeWidth={2} />
            {t("vaultUnreadableBanner")}
          </div>
        )}

        {videos.length > 0 && (
          <div className={styles.summaryBar}>
            <span>
              {hasActiveFilters
                ? t("fileCountOf", { shown: visibleItems.length, total: videos.length })
                : t("fileCount", { count: visibleItems.length })}
              {activeFilterNames.length > 0 && (
                <span className={styles.filteredBy}>
                  {" · "}
                  {t("filteredBy", { filters: activeFilterNames.join(", ") })}
                </span>
              )}
            </span>
            {hasActiveFilters && (
              <button className={styles.clearFiltersButton} onClick={clearFilters} type="button">
                {t("clearFilters")}
              </button>
            )}
          </div>
        )}
      </div>

      {showFullPageError ? (
        <div {...uiArea("library.emptyState")} className={styles.empty}>
          <AlertTriangle size={48} className={styles.emptyIcon} />
          <h3 className={styles.emptyTitle}>{t("errorTitle")}</h3>
          <p className={styles.emptySubtitle}>{t("errorSubtitle")}</p>
          <Button variant="primary" onClick={() => void refresh()}>
            <RefreshCw size={15} strokeWidth={1.8} />
            {t("retry")}
          </Button>
        </div>
      ) : visibleItems.length === 0 ? (
        <div {...uiArea("library.emptyState")} className={styles.empty}>
          <Library size={48} className={styles.emptyIcon} />
          {videos.length === 0 ? (
            <>
              <h3 className={styles.emptyTitle}>{isLoading ? t("loadingList") : t("empty")}</h3>
              {!isLoading && (
                <>
                  <p className={styles.emptySubtitle}>{t("emptySubtitle")}</p>
                  <Button variant="primary" onClick={() => navigate("/")}>
                    {t("goRecord")}
                  </Button>
                </>
              )}
            </>
          ) : (
            <>
              <h3 className={styles.emptyTitle}>{t("noMatch")}</h3>
              <p className={styles.emptySubtitle}>{t("noMatchSubtitle")}</p>
              <Button variant="ghost" onClick={clearFilters}>
                {t("clearFilters")}
              </Button>
            </>
          )}
        </div>
      ) : view === "grid" ? (
        <div {...uiArea("library.grid")} className={styles.grid}>
          {leading.map(({ video, copy }) => (
            <ReadyCopyCard
              ui={uiArea("library.readyCopyCard")}
              key={video.assetId}
              video={video}
              copy={copy}
              destination={copyDestinationOf(video, copy.destination)}
              onOpen={() => {
                markCopySeen(video.assetId);
                openDetail(video.assetId);
              }}
              onDismiss={() => dismissReadyCard(video.assetId)}
              onActed={() => noteCopyActedOn(video.assetId)}
            />
          ))}
          {visibleItems
            .filter((video) => !leadingIds.has(video.assetId))
            .map((video) => (
              <VideoCard
                ui={uiArea("library.videoCard")}
                key={video.assetId}
                video={video}
                destination={copyDestinationOf(video, readyInfo.get(video.assetId)?.destination)}
                badge={editBadge(video, lineage)}
                onNavigate={() => (video.stillCopying ? undefined : openDetail(video.assetId))}
                onEdit={canOpenInEditor(video) ? () => openItem(video) : undefined}
                onPrepare={
                  asPreparable(video) ? () => navigate(preparePath(video.assetId)) : undefined
                }
                onTags={
                  video.id !== null && !video.notInLibrary && !video.stillCopying
                    ? () => openTagPanel(video.assetId)
                    : undefined
                }
                selected={video.assetId === taggingId}
                justReady={unseenCopies.has(video.assetId)}
                tags={resolveTags(video.tagIds, tagApi.byId)}
                cloudAction={cloudActionFor(video)}
                moveMenu={moveMenuFor(video)}
                selection={selectionFor(video)}
                onDelete={() => {
                  const { id, assetId, title } = video;
                  if (id !== null) {
                    setPendingDelete({
                      id,
                      assetId,
                      title,
                      hasCloudCopy: video.availability === "local-and-cloud",
                    });
                  }
                }}
              />
            ))}
        </div>
      ) : (
        <div {...uiArea("library.list")} className={styles.scrollContainer}>
          <div className={styles.listContainer}>
            {visibleItems.map((video, i) => (
              <VideoRow
                ui={uiArea("library.videoRow")}
                key={video.assetId}
                video={video}
                isLast={i === visibleItems.length - 1}
                badge={editBadge(video, lineage)}
                onNavigate={() => (video.stillCopying ? undefined : openDetail(video.assetId))}
                onEdit={canOpenInEditor(video) ? () => openItem(video) : undefined}
                onPrepare={
                  asPreparable(video) ? () => navigate(preparePath(video.assetId)) : undefined
                }
                onTags={
                  video.id !== null && !video.notInLibrary && !video.stillCopying
                    ? () => openTagPanel(video.assetId)
                    : undefined
                }
                selected={video.assetId === taggingId}
                tags={resolveTags(video.tagIds, tagApi.byId)}
                cloudAction={cloudActionFor(video)}
                moveMenu={moveMenuFor(video)}
                selection={selectionFor(video)}
                onDelete={() => {
                  const { id, assetId, title } = video;
                  if (id !== null) {
                    setPendingDelete({
                      id,
                      assetId,
                      title,
                      hasCloudCopy: video.availability === "local-and-cloud",
                    });
                  }
                }}
              />
            ))}
          </div>
        </div>
      )}
      {(selection.active || moveProgress) && (
        <SelectionBar
          ui={uiArea("library.selectionBar")}
          count={selection.selected.length}
          onMoveTo={(target) => void runMove(selection.selected, target)}
          onClear={selection.clear}
          onDone={selection.stop}
        />
      )}
      {tagDrawer && (
        <TagPanel
          ui={uiArea("library.tagPanel")}
          video={tagging}
          tags={tagApi.tags}
          initialTab={tagDrawer.tab}
          onAssign={(next) =>
            // The same eligibility as the card's Tags button: a re-list can mark the item
            // while the drawer is open.
            tagging?.id && !tagging.notInLibrary && !tagging.stillCopying
              ? setTags(tagging.id, next)
              : undefined
          }
          onCreate={tagApi.create}
          onRename={tagApi.rename}
          onRecolor={tagApi.recolor}
          onDelete={tagApi.remove}
          onFilterTag={(id) => {
            if (!selectedTags.includes(id)) toggleTag(id);
            setTagDrawer(null);
          }}
          onOpenDetails={() => tagging && navigate(`/library/${tagging.assetId}`)}
          onClose={closeTagPanel}
        />
      )}

      {cloud.flagOn && (
        <TransferAnnouncer transfers={cloud.transfers} ready={cloud.transfersReady} />
      )}

      {cloud.flagOn && showCloudHeader && transfersOpen && (
        <TransfersPanel
          transfers={cloud.transfers}
          videos={videos}
          onClose={() => setTransfersOpen(false)}
          onCancel={(transferId) => void commands.cancel(transferId)}
          onRetry={(transferId) => void commands.retry(transferId)}
          onRetryAll={() => void commands.retryAllPending()}
          onClearFinished={() => void commands.clearFinished()}
          onSignIn={() => navigate("/sign-in", { state: { from: "/library" } })}
        />
      )}

      {pendingDelete && (
        <TrashConfirmDialog
          title={pendingDelete.title}
          hasCloudCopy={pendingDelete.hasCloudCopy}
          onCancel={() => setPendingDelete(null)}
          onMoveToTrash={confirmTrash}
          onDeleteNow={confirmDeleteNow}
        />
      )}
    </div>
  );
}
