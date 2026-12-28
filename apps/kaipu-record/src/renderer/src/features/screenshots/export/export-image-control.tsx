import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, ImageDown, TriangleAlert } from "lucide-react";
import { useTranslations } from "@kaipu/i18n";
import { formatSize } from "@renderer/features/library/format";
import { uiArea } from "@renderer/lib/ui-area";
import type { BackgroundId } from "../beautify/backgrounds";
import {
  EXPORT_SCALES,
  IMAGE_FORMATS,
  NAMED_PRESETS,
  QUALITY_MAX,
  QUALITY_MIN,
  QUALITY_STEP,
  exportLosesDetail,
  flattensTransparency,
  isLossy,
  maximumIsSharper,
  planExport,
  presetOf,
  settingsForPreset,
  settingsKey,
  withChange,
  type ImageExportSettings,
  type ImageFormat,
  type ExportScale,
  type NamedPresetId,
} from "./image-export-settings";
import styles from "./export-image-control.module.css";

/** How long after the last change the real size is measured (one encode per pause). */
const ESTIMATE_DEBOUNCE_MS = 250;

const FORMAT_LABEL: Record<ImageFormat, string> = { png: "PNG", jpeg: "JPEG", webp: "WebP" };

/** Each row's facts, as chips: ✓ is a plain fact, ⚠ a cost (the recording export sheet's idiom). */
const ROW_FACTS: Partial<
  Record<NamedPresetId, readonly { key: "exportFactNoLoss" | "exportFactHeavy"; warn: boolean }[]>
> = {
  maximum: [
    { key: "exportFactNoLoss", warn: false },
    { key: "exportFactHeavy", warn: true },
  ],
};

interface ExportImageControlProps {
  settings: ImageExportSettings;
  /** The person changed a setting; the page remembers it. */
  onSettingsChange(settings: ImageExportSettings): void;
  /**
   * The scale at which no added image loses pixels (`neededExportScale`, 1 when none does).
   * Maximum quality exports at it; any export planned below it warns about the loss.
   */
  neededScale: number;
  /** The needed scale had to be capped, so even Maximum quality loses some detail. */
  neededLimited: boolean;
  /** The export frame's 1× size (what the export box shows), or null while it is unknown. */
  frame: { w: number; h: number } | null;
  /** The beautify background: JPEG over "None" has transparent areas to flatten. */
  bg: BackgroundId;
  /** The beautify corner-radius slider: a rounded frame leaves transparent corners. */
  radius: number;
  open: boolean;
  onOpenChange(open: boolean): void;
  disabled: boolean;
  /** The name of the file just exported from here, for the button's done state. */
  exportedName: string | null;
  /** Encode for real with these settings and report the file size (the estimate). */
  measure(settings: ImageExportSettings): Promise<number>;
  /** Write the file: the save dialog follows. */
  onExport(settings: ImageExportSettings): void;
  /**
   * Changes whenever the scene does (a new object per edit, undo and redo included), so an open
   * popover measures again even when the frame keeps its size.
   */
  sceneRevision: object;
}

/**
 * The editor's image exporter (NIW2-852, canvas mode): a button that opens a small popover with
 * purpose-named rows (Recommended, Maximum quality, For web, Light), a collapsed Advanced section
 * (Format, Quality, Scale), the resulting pixel size, the real file size and Export. Settings are
 * remembered by the page, so the next open starts where this one ended.
 */
export function ExportImageControl({
  settings,
  onSettingsChange,
  neededScale,
  neededLimited,
  frame,
  bg,
  radius,
  open,
  onOpenChange,
  disabled,
  exportedName,
  measure,
  onExport,
  sceneRevision,
}: ExportImageControlProps): React.JSX.Element {
  const t = useTranslations("screenshots");
  const anchorRef = useRef<HTMLDivElement>(null);
  const preset = presetOf(settings);
  const plan = frame ? planExport(frame.w, frame.h, settings, neededScale) : null;
  const [advancedOpen, setAdvancedOpen] = useState(() => presetOf(settings) === "custom");
  const lossy = isLossy(settings.format);

  // The real size: encode once per pause in changing settings, never per keystroke of a drag.
  const [estimate, setEstimate] = useState<number | "failed" | null>(null);
  const measureRef = useRef(measure);
  measureRef.current = measure;
  const key = settingsKey(settings, neededScale);
  useEffect(() => {
    if (!open || !frame) return;
    let current = true;
    setEstimate(null);
    const timer = setTimeout(() => {
      measureRef
        .current(settings)
        .then((size) => current && setEstimate(size))
        .catch(() => current && setEstimate("failed"));
    }, ESTIMATE_DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // `settings` is covered by `key`; `frame` by its sides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key, frame?.w, frame?.h, sceneRevision]);

  // Esc closes the popover only, ahead of the crop overlay's own listener (as the Add image menu does).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onOpenChange(false);
      anchorRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onOpenChange]);

  const presetName = (id: NamedPresetId | "custom"): string => {
    switch (id) {
      case "recommended":
        return t("exportPresetRecommended");
      case "maximum":
        return t("exportPresetMaximum");
      case "web":
        return t("exportPresetWeb");
      case "small":
        return t("exportPresetLight");
      case "custom":
        return t("exportPresetCustom");
    }
  };
  const presetHint = (id: NamedPresetId | "custom"): string => {
    switch (id) {
      case "recommended":
        return t("exportHintRecommended");
      case "maximum":
        return t("exportHintMaximum");
      case "web":
        return t("exportHintWeb");
      case "small":
        return t("exportHintLight");
      case "custom":
        return t("exportHintCustom");
    }
  };
  const scaleName = (scale: ExportScale): string => {
    switch (scale) {
      case 0.5:
        return t("exportScaleHalf");
      case 1:
        return t("exportScaleOriginal");
      case 2:
        return t("exportScaleDouble");
    }
  };
  const rows: readonly (NamedPresetId | "custom")[] =
    preset === "custom" ? [...NAMED_PRESETS, "custom"] : NAMED_PRESETS;
  // Some images would be drawn with fewer pixels than they have: say so when this export, as
  // planned, ends below the needed scale (any row). When the needed scale itself was capped, say
  // that instead, since even Maximum loses some. The hint picks Maximum only when that is sharper.
  const losesDetail = frame !== null && exportLosesDetail(frame.w, frame.h, settings, neededScale);
  const showDetailHint = losesDetail || neededLimited;
  // Clickable only when Maximum would actually export sharper than the current settings do.
  const hintIsAction = frame !== null && maximumIsSharper(frame.w, frame.h, settings, neededScale);
  const hintText = neededLimited ? t("exportDetailLimited") : t("exportDetailHint");

  return (
    <div
      {...uiArea("editorImage.exportImage")}
      ref={anchorRef}
      className={styles.anchor}
      data-open={open}
    >
      <button
        type="button"
        className={styles.button}
        data-done={exportedName !== null}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={exportedName ? t("exportedPdf") : t("exportImage")}
        title={exportedName ? t("exportedPdfTitle", { name: exportedName }) : t("exportImageTitle")}
        onClick={() => onOpenChange(!open)}
      >
        {exportedName ? <Check size={16} /> : <ImageDown size={16} />}
        <span className={styles.label}>{exportedName ? t("exportedPdf") : t("exportImage")}</span>
      </button>
      {open && (
        <>
          <div className={styles.backdrop} onClick={() => onOpenChange(false)} aria-hidden />
          <div className={styles.popover} role="dialog" aria-label={t("exportImageDialog")}>
            <div className={styles.rows} role="radiogroup" aria-label={t("exportPresetLabel")}>
              {rows.map((id) => {
                const active = preset === id;
                const facts =
                  id === "custom"
                    ? undefined
                    : // Maximum at a needed scale of 1 is the same 1× PNG as Recommended: no claim.
                      id === "maximum" && neededScale <= 1
                      ? undefined
                      : ROW_FACTS[id]?.filter(
                          (f) => !(f.key === "exportFactNoLoss" && neededLimited),
                        );
                return (
                  <div
                    key={id}
                    className={styles.row}
                    data-active={active}
                    onClick={() => id !== "custom" && onSettingsChange(settingsForPreset(id))}
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-labelledby={`export-row-${id}-name`}
                      aria-describedby={`export-row-${id}-hint`}
                      className={styles.rowRadio}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (id !== "custom") onSettingsChange(settingsForPreset(id));
                      }}
                    >
                      <span className={styles.radioDot} aria-hidden />
                      <span className={styles.rowText}>
                        <span className={styles.rowName} id={`export-row-${id}-name`}>
                          {presetName(id)}
                        </span>
                        <span className={styles.rowHint} id={`export-row-${id}-hint`}>
                          {presetHint(id)}
                        </span>
                      </span>
                    </button>
                    {facts && (
                      <ul className={styles.facts}>
                        {facts.map((f) => (
                          <li key={f.key} className={styles.fact} data-warn={f.warn}>
                            {f.warn ? (
                              <TriangleAlert size={11} strokeWidth={2} aria-hidden />
                            ) : (
                              <Check size={11} strokeWidth={2.4} aria-hidden />
                            )}
                            {t(f.key)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>

            {showDetailHint &&
              (hintIsAction ? (
                <button
                  {...uiArea("editorImage.exportDetailHint")}
                  type="button"
                  className={styles.detailHint}
                  onClick={() => onSettingsChange(settingsForPreset("maximum"))}
                >
                  <TriangleAlert size={13} strokeWidth={2} aria-hidden />
                  {hintText}
                </button>
              ) : (
                <p {...uiArea("editorImage.exportDetailHint")} className={styles.detailHint}>
                  <TriangleAlert size={13} strokeWidth={2} aria-hidden />
                  {hintText}
                </p>
              ))}

            <div {...uiArea("editorImage.exportAdvanced")} className={styles.advanced}>
              <button
                type="button"
                className={styles.disclosure}
                aria-expanded={advancedOpen}
                aria-controls={advancedOpen ? "export-advanced-body" : undefined}
                onClick={() => setAdvancedOpen(!advancedOpen)}
              >
                <ChevronRight size={14} aria-hidden />
                {t("exportAdvanced")}
              </button>
              {advancedOpen && (
                <div className={styles.advancedBody} id="export-advanced-body">
                  <div className={styles.field}>
                    <span className={styles.fieldLabel} id="export-format-label">
                      {t("exportFormatLabel")}
                    </span>
                    <div
                      className={styles.segments}
                      role="radiogroup"
                      aria-labelledby="export-format-label"
                    >
                      {IMAGE_FORMATS.map((format) => (
                        <button
                          key={format}
                          type="button"
                          role="radio"
                          aria-checked={settings.format === format}
                          className={styles.segment}
                          onClick={() => onSettingsChange(withChange(settings, { format }))}
                        >
                          {FORMAT_LABEL[format]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className={styles.field}>
                    <label className={styles.fieldLabel} htmlFor="export-quality">
                      {t("exportQualityLabel")}
                      <span className={styles.value}>
                        {lossy ? `${Math.round(settings.quality * 100)}%` : t("exportLossless")}
                      </span>
                    </label>
                    <input
                      id="export-quality"
                      type="range"
                      className={styles.range}
                      min={QUALITY_MIN}
                      max={QUALITY_MAX}
                      step={QUALITY_STEP}
                      value={settings.quality}
                      disabled={!lossy}
                      onChange={(e) =>
                        onSettingsChange(withChange(settings, { quality: Number(e.target.value) }))
                      }
                    />
                  </div>

                  <div className={styles.field}>
                    <span className={styles.fieldLabel} id="export-scale-label">
                      {t("exportScaleLabel")}
                    </span>
                    <div
                      className={styles.scaleList}
                      role="radiogroup"
                      aria-labelledby="export-scale-label"
                    >
                      {EXPORT_SCALES.map((scale) => (
                        <button
                          key={scale}
                          type="button"
                          role="radio"
                          aria-checked={settings.scale === scale}
                          className={styles.scaleOption}
                          onClick={() => onSettingsChange(withChange(settings, { scale }))}
                        >
                          <span>{scaleName(scale)}</span>
                          <span className={styles.value}>{`${scale}×`}</span>
                        </button>
                      ))}
                      <button
                        type="button"
                        role="radio"
                        aria-checked={settings.scale === "max"}
                        className={styles.scaleOption}
                        onClick={() => onSettingsChange(withChange(settings, { scale: "max" }))}
                      >
                        <span>{t("exportScaleMax")}</span>
                        <span className={styles.value}>{`${neededScale}×`}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className={styles.result} aria-live="polite">
              <span className={styles.pixels}>
                {plan ? t("exportPixelSize", { width: plan.width, height: plan.height }) : "—"}
              </span>
              <span
                className={styles.size}
                data-state={typeof estimate === "number" ? "ready" : "wait"}
              >
                {estimate === "failed"
                  ? t("exportEstimateFailed")
                  : estimate === null
                    ? t("exportEstimating")
                    : t("exportEstimate", { size: formatSize(estimate) })}
              </span>
            </div>

            {flattensTransparency(settings.format, bg, radius) && (
              <p {...uiArea("editorImage.exportJpegNotice")} className={styles.notice} role="note">
                {t("exportJpegNotice")}
              </p>
            )}

            <button
              type="button"
              className={styles.primary}
              disabled={disabled || !frame}
              onClick={() => onExport(settings)}
            >
              <ImageDown size={16} />
              {t("exportAction")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
